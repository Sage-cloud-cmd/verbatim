import { z } from "zod";
import { Cursor, Id, IsoDateTime, Title } from "./common";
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

/**
 * The longest a server may be configured to hold one call on for a transcript. What a call asks
 * for (`wait_seconds`) can only shorten the configured wait, never stretch it.
 */
export const MCP_MAX_WAIT_SECONDS = 240;

/**
 * What to do after an answer about a transcript. The server decides, from the state, the job's
 * age, the video's length and how fast comparable transcriptions ran, so the model neither
 * guesses whether holding on is worth it nor counts its calls.
 * `read`: the transcript is ready. `wait`: call get_video_status again now (it holds on too).
 * `later`: it takes longer than a person should sit through; tell them `eta_seconds` and stop.
 * `failed`: explain `transcript.error`.
 * `stalled`: no worker is running, so the job will not move; send the user to the site owner.
 */
export const McpNext = z.enum(["read", "wait", "later", "failed", "stalled"]);
export type McpNext = z.infer<typeof McpNext>;

/**
 * What `eta_seconds` rests on. `progress`: how far this job has come in the time it has run.
 * `history`: the video's length at the pace of recent transcriptions of comparable length.
 * `default`: the length at a cautious built-in pace, while there is no such history.
 * `recheck`: the job is well past what was expected and nothing says when it will end;
 * `eta_seconds` is then when to ask again, not a remaining time.
 */
export const McpEtaBasis = z.enum(["progress", "history", "default", "recheck"]);
export type McpEtaBasis = z.infer<typeof McpEtaBasis>;

const WaitSeconds = z
  .number()
  .int()
  .min(0)
  .max(MCP_MAX_WAIT_SECONDS)
  .describe(
    "Usually omit: the server holds on for as long as its clients allow. A smaller number shortens that, a larger one is cut to it; 0 answers at once.",
  );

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

/** Characters a page of transcript holds unless a call asks otherwise (`max_chars`). */
export const MCP_PAGE_CHARS = 8000;

/**
 * Where a page of transcript stands, for continuing with get_transcript: what it covered, where
 * the next one starts (null at the end), the revision to pass as `expected_revision`, and whether
 * speakers are still being told apart (they then arrive as a new revision).
 */
const PageInfo = {
  returned_range: z.object({ from_seconds: Seconds, to_seconds: Seconds }).nullable(),
  next_from_seconds: Seconds.nullable(),
  has_more: z.boolean(),
  transcript_revision: z.number().int().positive().nullable(),
  origin: TranscriptOrigin.nullable(),
  speakers_pending: z.boolean(),
};

/**
 * A video after the call held on for its transcript. `eta_seconds` is about how long the
 * transcript still needs and `eta_basis` what that rests on; both null when nothing tells (the
 * length is unknown until the audio is fetched). With `later` there is always a number: it is
 * what the user is told to wait before asking again.
 *
 * With `read`, the text of the answer carries the first page of the transcript, exactly as
 * get_transcript would give it, and `transcript` says where that page stands. The words are in
 * the text only, not repeated here; `transcript` is null when no page is in the text (any other
 * `next`, or the page could not be read just then: get_transcript reads it).
 */
const Awaited = {
  video: McpVideo,
  next: McpNext,
  eta_seconds: Seconds.nullable(),
  eta_basis: McpEtaBasis.nullable(),
  transcript: z.object(PageInfo).nullable(),
};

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
      "Add a video to the library, start transcribing it and hold on for the transcript, reporting progress. Pass a link, or the whole share text copied from an app exactly as the user pasted it: the first http(s) link in it is used. Fetches Bilibili and Douyin links and public audio/video URLs; a video already in the library is returned instead. Then follow next. read: the transcript is ready and the answer carries its first page (the whole text for videos up to about 20 minutes): answer what the user asked from it, and continue with get_transcript only where it says more follows. wait: call get_video_status now, it holds on too; the server decides how long waiting is worth it, do not count calls. later: it needs longer than a chat should wait; tell the user the time the answer gives (eta_seconds) and stop waiting. stalled: the transcription service is not running; tell the user to contact the site owner, do not wait or retry. failed: explain transcript.error; when it is a Douyin video the server could not fetch (private, removed, or Douyin refused the request), offer a link from create_upload_link for the user to upload it after saving it to the phone (分享 → 保存本地). Xiaoe and YouTube cannot be fetched by the server: on a phone or tablet, have the user screen-record it, then give them a link from create_upload_link; on a computer the Verbatim browser extension imports that page directly.",
    input: z.object({ url: z.string().min(1).max(2000), wait_seconds: WaitSeconds.optional() }),
    output: z.object({ ...Awaited, reused: z.boolean() }),
  }),

  get_video_status: tool({
    title: "Get video status",
    description:
      "Wait for one video's transcript. While it is still being made the call holds on and reports progress, so call it again rather than asking the user to wait. It answers like transcribe_video: follow next, and with read the answer carries the first page of the transcript. Use it when an answer says so (next: wait) or when the user comes back to a video that was still being transcribed; a video already transcribed is read with get_transcript or get_video_context.",
    input: z.object({ video_id: Id, wait_seconds: WaitSeconds.optional() }),
    output: z.object(Awaited),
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
      "Read original transcript paragraphs (~45 seconds, broken at speaker changes) to verify notes and facts. origin identifies ASR or platform subtitles; neither guarantees accurate names. Speaker numbers distinguish voices, not identities. Use from_seconds/to_seconds for a range. Pages stop near max_chars (one paragraph may exceed it); continue with next_from_seconds AND expected_revision=transcript_revision. complete means this requested range was fully read, not that all video content fit on the page. A changed revision requires restarting the read. returned_range reports the actual overlapping paragraphs, which may extend beyond requested bounds. speakers_pending: voices are still being told apart; if more than one is found the transcript gets a new revision with speaker numbers a minute or two later.",
    input: z.object({
      video_id: Id,
      from_seconds: Seconds.default(0),
      to_seconds: Seconds.optional(),
      max_chars: z.number().int().min(1000).max(20_000).default(MCP_PAGE_CHARS),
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
      /**
       * `next_from_seconds` is null at the end of the transcript (or of `to_seconds`) and always
       * ahead of `from_seconds`.
       */
      ...PageInfo,
      complete: z.boolean(),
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
          /** Voices are still being told apart; a new revision with speakers may follow. */
          speakers_pending: z.boolean(),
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
  create_upload_link: tool({
    title: "Create upload link",
    description:
      "Make a one-time link the user opens on their phone, tablet or computer to upload one video or audio file into their library without signing in: a video saved from Douyin, a screen recording of a 小鹅通 course or a YouTube video, a voice memo. Use it when the user has a file to transcribe or transcribe_video says the server cannot fetch the link. Pass what it is as title when known (e.g. the title in a Douyin share text). Give the url to the user exactly as returned; it works once and expires in 24 hours. Recordings without sound are refused on the page. When the user says it is uploaded, call get_upload_link with link_id.",
    input: z.object({ title: Title.optional() }),
    output: z.object({ url: z.string(), link_id: Id, expires_at: IsoDateTime }),
  }),

  get_upload_link: tool({
    title: "Get upload link",
    description:
      "Whether the user has uploaded through a link from create_upload_link, and the video it made: then follow it with get_video_status like any other video. An expired or unused link can simply be replaced by a new one.",
    input: z.object({ link_id: Id }),
    output: z.object({
      state: z.enum(["open", "used", "expired"]),
      expires_at: IsoDateTime,
      video: McpVideo.nullable(),
    }),
  }),
} as const;

export type McpToolName = keyof typeof mcpTools;

/** Sent in the MCP `initialize` result. Tool text output is written in Chinese for the same readers. */
export const mcpServer = {
  name: "Verbatim",
  instructions:
    "Verbatim 是用户自己的视频转文字库。先用 search_videos 或 list_videos 找视频；最近转录完成用 sort=recent_transcript 和 transcript_state=ready。找到视频先用 get_video_context 看材料、来源、目录和下一步；指定视频检索用 search_videos(video_id=...)。" +
    "用户发来视频链接，或从 App 里复制出来的整段分享文字，就原样交给 transcribe_video：它会等转录并报告进度，然后按返回的 next 做。read：转录好了，返回里已经带着原文第一页（约 20 分钟以内的视频就是全文），直接据此回答用户原来的问题，提示还有下一页时再用 get_transcript 接着读；用户只发了链接没有提问，就告诉他转好了，问他要讲重点、出题还是看笔记。wait：马上再调用 get_video_status，它也会等；值不值得继续等由服务器判断，不用自己数次数。later：把返回里给出的时间告诉用户，请他到时候再来问，这一轮不要再等。stalled：转录服务没有在运行，请用户联系站长，不要再等，也不要重试。failed：说明原因。" +
    "长原文要跟随 next_from_seconds 分页并传 expected_revision=transcript_revision，不要把一页当成全文。仅在用户要求重试或生成笔记时调用 retry_transcription 或 generate_video_notes；遇到失败先解释原因。" +
    "AI 笔记是模型写的概览和目录，用来了解讲了什么、定位在哪一段；原文（get_transcript）才是依据：引用原话、用到事实和数字、判断是谁说的、出题和判对错之前，先按笔记小节标题的时间区间或 search_videos 的命中时刻读那一段原文核对，两者不一致时以原文为准。" +
    "原文是语音识别结果，专名和术语可能有同音错字。有的视频按声音标了说话人 1、说话人 2……，编号不代表身份，要结合开场介绍、谁提问谁回答来判断谁是主持人、谁是嘉宾，拿不准就说「说话人 1」；没有标注的，分不清是谁说的就照实说原文没有标注，不要替原文认定。" +
    "抖音链接和 B 站一样直接交给 transcribe_video，服务器会自己取；取不到时（视频不公开、已删除，或抖音暂时拒绝了请求）说明原因，请用户把视频保存到手机（分享 → 保存本地）后用 create_upload_link 上传。小鹅通、YouTube 服务器抓不到：用户在手机或平板上，就请他录屏，再用 create_upload_link 给他一个上传链接，传好后用 get_upload_link 找到视频；用户手机里已有要转录的视频或录音时也这样做。用户在电脑上，也可以在那个页面用 Verbatim 浏览器扩展。引用内容时保留 [mm:ss](链接) 时间戳，方便用户跳回原视频。",
} as const;
