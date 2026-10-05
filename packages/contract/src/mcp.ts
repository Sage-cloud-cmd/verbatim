import { z } from "zod";
import { Cursor, Id, IsoDateTime } from "./common";
import {
  LibraryCategory,
  LibrarySort,
  NotesState,
  Platform,
  Speaker,
  TranscriptOrigin,
  TranscriptState,
} from "./library";

/*
 * Tools served at `/mcp` (streamable HTTP, `Authorization: Bearer <mcp token>`).
 * Every tool returns `structuredContent` matching `output`, plus a Markdown `text` rendering
 * for models that ignore structured output. Timestamps in text are `[mm:ss](link)` when the
 * platform supports jumping to a time, plain `[mm:ss]` otherwise.
 * Field names are snake_case because models read them.
 */

const Seconds = z.number().nonnegative();

export const McpVideo = z.object({
  video_id: Id,
  title: z.string(),
  platform: Platform,
  source_url: z.string().nullable(),
  duration_seconds: Seconds.nullable(),
  created_at: IsoDateTime,
  transcribed_at: IsoDateTime.nullable(),
  transcript: TranscriptState,
  notes: NotesState,
});
export type McpVideo = z.infer<typeof McpVideo>;

const McpParagraph = z.object({
  start_seconds: Seconds,
  end_seconds: Seconds,
  text: z.string(),
  speaker: Speaker.optional(),
  link: z.string().nullable(),
});

const McpNotes = z.object({
  markdown: z.string(),
  revision: z.number().int().positive(),
  edited: z.boolean(),
  stale: z.boolean(),
  model: z.string().nullable(),
  updated_at: IsoDateTime,
  truncated: z.boolean(),
});

const tool = <I extends z.ZodObject, O extends z.ZodObject>(t: {
  title: string;
  description: string;
  input: I;
  output: O;
}) => t;

export const mcpTools = {
  list_videos: tool({
    title: "List videos",
    description:
      "List the user's videos with filters and total count. sort=recent_transcript orders by last successful transcription, not when added; transcript_state=ready finds readable videos. after is inclusive and before exclusive; date_field chooses added or transcribed date. Omit cursor on the first page; reuse next_cursor exactly with the same filters and sort.",
    input: z.object({
      limit: z.number().int().min(1).max(50).default(20),
      cursor: Cursor.describe(
        "Omit on first page; reuse the exact next_cursor with unchanged filters and sort. Never invent a cursor.",
      ).optional(),
      category: LibraryCategory.optional(),
      platform: Platform.optional(),
      transcript_state: z
        .enum(["queued", "fetching", "transcribing", "ready", "failed"])
        .optional(),
      sort: LibrarySort.default("newest"),
      date_field: z.enum(["added", "transcribed"]).default("added"),
      after: IsoDateTime.optional(),
      before: IsoDateTime.optional(),
    }),
    output: z.object({
      videos: z.array(McpVideo),
      next_cursor: Cursor.nullable(),
      total: z.number().int().nonnegative(),
    }),
  }),

  search_videos: tool({
    title: "Search videos",
    description:
      "Search titles and transcript text, optionally in one video_id. Transcript evidence comes before title-only matches. Returns original context around matches, timestamps, speaker numbers and source revisions. Overlapping context windows are merged. context_truncated means read the range with get_transcript for complete evidence. Omit cursor on first page and reuse next_cursor with the same query and video_id.",
    input: z.object({
      query: z.string().min(1).max(200),
      limit: z.number().int().min(1).max(30).default(10),
      video_id: Id.optional(),
      cursor: Cursor.optional(),
      context_seconds: Seconds.max(120).default(15),
    }),
    output: z.object({
      hits: z.array(
        z.object({
          video_id: Id,
          title: z.string(),
          start_seconds: Seconds.nullable(),
          link: z.string().nullable(),
          snippet: z.string(),
          match: z.enum(["title", "transcript"]),
          end_seconds: Seconds.nullable(),
          matched_seconds: z.array(Seconds),
          context: z.array(McpParagraph),
          context_truncated: z.boolean(),
          transcript_revision: z.number().int().positive().nullable(),
        }),
      ),
      total: z.number().int().nonnegative(),
      next_cursor: Cursor.nullable(),
    }),
  }),

  transcribe_video: tool({
    title: "Transcribe video",
    description:
      "Add a Bilibili link or a public audio/video URL to the library and start transcribing it. If the video is already there, returns it instead. Transcription takes a few minutes: poll get_video_status. Douyin, Xiaoe and YouTube cannot be fetched by the server; ask the user to use the Verbatim browser extension on that page.",
    input: z.object({ url: z.string().min(1).max(2000) }),
    output: z.object({ video: McpVideo, reused: z.boolean() }),
  }),

  get_video_status: tool({
    title: "Get video status",
    description:
      "Transcript and notes progress of one video. Read the transcript once transcript.state is ready.",
    input: z.object({ video_id: Id }),
    output: z.object({ video: McpVideo }),
  }),

  get_video_notes: tool({
    title: "Get video notes",
    description:
      "The AI notes for one video, as Markdown with timestamp links: a title, a short overview, sections whose headings carry the time range they cover, and a conclusion. Use them as an overview and a map of where things are said. They are written by a model, so details can be missing, slightly off or over-interpreted: before quoting, using a fact or number, saying who said something, or writing questions and answers from them, read that range with get_transcript. `stale` means the transcript changed after the notes were written.",
    input: z.object({ video_id: Id }),
    output: z.object({
      video_id: Id,
      title: z.string(),
      markdown: z.string(),
      edited: z.boolean(),
      stale: z.boolean(),
      revision: z.number().int().positive(),
      updated_at: IsoDateTime,
      model: z.string().nullable(),
      transcript_revision: z.number().int().positive().nullable(),
    }),
  }),

  get_transcript: tool({
    title: "Get transcript",
    description:
      "Read original transcript paragraphs (~45 seconds, broken at speaker changes) to verify notes and facts. origin identifies ASR or platform subtitles; neither guarantees accurate names. Speaker numbers distinguish voices, not identities. Use from_seconds/to_seconds for a range. Pages stop near max_chars (one paragraph may exceed it); continue with next_from_seconds AND expected_revision=transcript_revision. complete means this requested range was fully read, not that all video content fit on the page. A changed revision requires restarting the read. returned_range reports the actual overlapping paragraphs, which may extend beyond requested bounds.",
    input: z.object({
      video_id: Id,
      from_seconds: Seconds.default(0),
      to_seconds: Seconds.optional(),
      max_chars: z.number().int().min(1000).max(20_000).default(8000),
      expected_revision: z.number().int().positive().optional(),
    }),
    output: z.object({
      video_id: Id,
      title: z.string(),
      paragraphs: z.array(
        z.object({
          start_seconds: Seconds,
          end_seconds: Seconds,
          text: z.string(),
          /** 0, 1, … by voice, when speakers were told apart; shown as 说话人 1, 说话人 2… */
          speaker: Speaker.optional(),
          link: z.string().nullable(),
        }),
      ),
      /** Null at the end of the transcript (or of `to_seconds`). Always ahead of `from_seconds`. */
      next_from_seconds: Seconds.nullable(),
      transcript_revision: z.number().int().positive().nullable(),
      origin: TranscriptOrigin.nullable(),
      has_more: z.boolean(),
      complete: z.boolean(),
      returned_range: z.object({ from_seconds: Seconds, to_seconds: Seconds }).nullable(),
    }),
  }),

  get_video_context: tool({
    title: "Get video learning context",
    description:
      "Get a video's metadata, processing status, transcript provenance/revision, bounded existing AI notes and real timestamped chapter headings in one call. Start here after locating a video. Notes are an overview, not original evidence; verify facts, voices and quotes with get_transcript. max_chars budgets notes and chapter text; fixed metadata is extra. Truncation is explicit. This tool never generates content or starts a job.",
    input: z.object({
      video_id: Id,
      max_chars: z.number().int().min(1000).max(20_000).default(8000),
    }),
    output: z.object({
      video: McpVideo,
      detail_url: z.string(),
      language: z.string().nullable(),
      can_retry_transcription: z.boolean(),
      transcript_info: z
        .object({
          origin: TranscriptOrigin,
          engine: z.string().nullable(),
          revision: z.number().int().positive(),
          segment_count: z.number().int().nonnegative(),
          updated_at: IsoDateTime.nullable(),
        })
        .nullable(),
      notes: McpNotes.nullable(),
      chapters: z.array(
        z.object({
          title: z.string(),
          start_seconds: Seconds,
          end_seconds: Seconds.nullable(),
          link: z.string().nullable(),
        }),
      ),
      chapters_truncated: z.boolean(),
      next_actions: z.array(z.string()),
    }),
  }),

  retry_transcription: tool({
    title: "Retry transcription",
    description:
      "Request transcription again only when the user asks to retry or rerecord this video. Reuses an active task. Requires a fetchable source or retained audio; may incur ASR charges. Read status to diagnose failures; do not automatically retry on a normal read failure. Existing edited notes follow the library's stale-note rule.",
    input: z.object({ video_id: Id }),
    output: z.object({ video: McpVideo, reused: z.boolean() }),
  }),

  generate_video_notes: tool({
    title: "Generate video notes",
    description:
      "Generate or regenerate notes only when the user asks. Requires a ready transcript and configured LLM; may incur LLM charges. Reuses an active notes task. Regeneration replaces existing notes, including prior manual edits; tell the user this when they request regeneration of edited notes. Reading context or notes never requires running this tool.",
    input: z.object({ video_id: Id }),
    output: z.object({ video: McpVideo, reused: z.boolean() }),
  }),
} as const;

export type McpToolName = keyof typeof mcpTools;

/** Sent in the MCP `initialize` result. Tool text output is written in Chinese for the same readers. */
export const mcpServer = {
  name: "Verbatim",
  instructions:
    "Verbatim 是用户自己的视频转文字库。先用 search_videos 或 list_videos 找视频；最近转录完成用 sort=recent_transcript 和 transcript_state=ready。找到视频先用 get_video_context 看材料、来源、目录和下一步；指定视频检索用 search_videos(video_id=...)。新链接用 transcribe_video 提交，再用 get_video_status 查询进度。" +
    "长原文要跟随 next_from_seconds 分页并传 expected_revision=transcript_revision，不要把一页当成全文。仅在用户要求重试或生成笔记时调用 retry_transcription 或 generate_video_notes；遇到失败先解释原因，不要无限轮询。" +
    "AI 笔记是模型写的概览和目录，用来了解讲了什么、定位在哪一段；原文（get_transcript）才是依据：引用原话、用到事实和数字、判断是谁说的、出题和判对错之前，先按笔记小节标题的时间区间或 search_videos 的命中时刻读那一段原文核对，两者不一致时以原文为准。" +
    "原文是语音识别结果，专名和术语可能有同音错字。有的视频按声音标了说话人 1、说话人 2……，编号不代表身份，要结合开场介绍、谁提问谁回答来判断谁是主持人、谁是嘉宾，拿不准就说「说话人 1」；没有标注的，分不清是谁说的就照实说原文没有标注，不要替原文认定。" +
    "抖音、小鹅通、YouTube 服务器抓不到，请用户在那个页面用 Verbatim 浏览器扩展。引用内容时保留 [mm:ss](链接) 时间戳，方便用户跳回原视频。",
} as const;
