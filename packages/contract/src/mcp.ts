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
 * for models that ignore structured output. Timestamps in text are `[mm:ss](link)`, and every
 * `link` of a moment opens it: on the original where the platform can jump to a time (Bilibili,
 * YouTube), else on the video's page in Verbatim (`<origin>/videos/<id>?t=<ms>`), which opens
 * its transcript there. `link` fields stay nullable for clients written when they could be null.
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
 * `read`: the transcript is ready. `wait`: call get_video_status again now (it holds on too);
 * said only while the transcript is expected within two more such calls, since the conversation
 * has the rest of its turn to read and answer in (DeepTutor gives a turn 8 model rounds).
 * `later`: it takes longer than that; tell them `eta_seconds` and stop. While a video's first
 * transcript is being made, the answer then carries what is recognised so far, to answer from.
 * `failed`: explain `transcript.error`.
 * `stalled`: no worker is running, so the job will not move; send the user to the site owner.
 */
export const McpNext = z.enum(["read", "wait", "later", "failed", "stalled"]);
export type McpNext = z.infer<typeof McpNext>;

/**
 * What `eta_seconds` rests on. `progress`: how far this job has come in the time it has run.
 * `history`: the video's length at the pace of recent transcriptions of comparable length.
 * `default`: the length at a cautious built-in pace, while there is no such history.
 * `download`: while the audio is still being fetched, the rest of the download at its pace so
 * far; recognising the audio comes after it, so `eta_seconds` is then a least.
 * `recheck`: the job is well past what was expected and nothing says when it will end;
 * `eta_seconds` is then when to ask again, not a remaining time.
 */
export const McpEtaBasis = z.enum(["progress", "history", "default", "download", "recheck"]);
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
  /** The series (a course, a multi-part video) it is a part of, and which part; else null. */
  series: z
    .object({
      series_id: Id,
      title: z.string(),
      index: z.number().int().positive(),
      total: z.number().int().positive().nullable(),
    })
    .nullable()
    .optional(),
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
  /**
   * With `later`, while the video's first transcript is still being made: the text recognised so
   * far that the answer's text carries, from the start of the video to `to_seconds` (recognition
   * has reached `recognized_to_seconds`). Not the transcript: no revision, no speakers, replaced
   * once the transcript is stored. Absent when the answer carries none.
   */
  text_so_far: z.object({ to_seconds: Seconds, recognized_to_seconds: Seconds }).optional(),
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
  // Listed first on purpose: it is where a conversation about a new video starts, and a client
  // that shows the model the server's `instructions` on one tool only (the DeepTutor patch in
  // deploy/deeptutor) puts them on the first tool listed.
  transcribe_video: tool({
    title: "Transcribe video",
    description:
      "Add a video to the library, transcribe it and hold on for the transcript, reporting progress. Pass a link, or the whole share text copied from an app exactly as the user pasted it (the first http(s) link in it is used). The server fetches Bilibili and Douyin links and public audio/video URLs itself; a video already in the library is returned instead of being transcribed again, and so is the video a link to its page on this Verbatim site names (…/videos/<id>, with or without ?t=). The answer ends with the one thing to do next (next). read: the transcript is ready and its first page is in the answer (the whole text for videos up to about 20 minutes), so answer what the user asked from it. wait: call get_video_status now, it holds on too; the server decides how long waiting is worth it, do not count calls. later: stop waiting this turn and tell the user the time the answer gives; when the answer carries the text recognised so far, first answer from it and say how far it reaches. stalled: the transcription service is down; send the user to the site owner, do not wait or retry. failed: explain the reason the answer gives. For links the server cannot fetch (Xiaoe, YouTube, other sites) and Douyin videos it could not get, the answer says how the user can hand the video over: on a computer the browser extension, for the sites it works on (then call transcribe_video again with the same link: it finds that video and waits for it), else a file through create_upload_link. A Bilibili link to a video with several parts (分P) names one part (?p=, else the first): the answer says how many there are; offer the rest, and call again with all_parts=true if the user wants them.",
    input: z.object({
      url: z.string().min(1).max(2000),
      all_parts: z
        .boolean()
        .optional()
        .describe(
          "Bilibili videos with several parts (分P) only, when the user asks for all of them: every part is queued (parts already in the library are left as they are), then this call goes on for the part the link names.",
        ),
      wait_seconds: WaitSeconds.optional(),
    }),
    output: z.object({
      ...Awaited,
      /** The video was in the library already. */
      reused: z.boolean(),
      /** It was there with a failed transcription, and this call queued it again. */
      resubmitted: z.boolean(),
    }),
  }),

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
      series_id: Id.describe(
        "Only the parts of this series (from a video's series), in their order.",
      ).optional(),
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
      "Search titles and transcript text, optionally in one video_id. The query is matched literally, as one piece inside a single spoken sentence or a title: no synonyms, no several keywords at once, no questions. Use a short phrase the speaker would actually say; no hits does not mean the topic is absent (read the transcript to be sure). Transcript evidence comes before title-only matches. Returns original context around matches, timestamps, speaker numbers and source revisions. Overlapping context windows are merged. context_truncated means read the range with get_transcript for complete evidence. Omit cursor on first page and reuse next_cursor with the same query and video_id.",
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
      /**
       * Without `video_id`: every video with a match and how many matches it has, most first (at
       * most 50), what the text opens with. A page gives a few matches of each video in turn, so
       * this, not the page, says how far a topic reaches. Absent within one video.
       */
      videos: z
        .array(z.object({ video_id: Id, title: z.string(), hits: z.number().int().positive() }))
        .optional(),
    }),
  }),

  get_video_status: tool({
    title: "Get video status",
    description:
      "Wait for one video's transcript: the call holds on while it is being made and reports progress, then answers like transcribe_video (follow next; with read the first page of the transcript is in the answer; with later, the text recognised so far may be, to answer from now, saying how far it reaches). Call it when an answer says so (next: wait) or when the user comes back to a video that was still being transcribed. A video already transcribed is read with get_transcript or get_video_context.",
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
      "Read original transcript paragraphs (~45 seconds, broken at speaker changes) to verify notes and facts. origin identifies ASR or platform subtitles; neither guarantees accurate names. Speaker numbers distinguish voices, not identities. Use from_seconds/to_seconds for a range. Pages stop near max_chars (one paragraph may exceed it); continue with next_from_seconds AND expected_revision=transcript_revision. complete means this requested range was fully read, not that all video content fit on the page. A changed revision requires restarting the read. returned_range reports the actual overlapping paragraphs, which may extend beyond requested bounds. speakers_pending: voices are still being told apart; a new revision with speaker numbers may follow within a minute or two. While a video's first transcription is still running, it returns the text recognised so far instead, said to be that (no revision, it may still change): answer from it saying how far it reaches.",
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
      /**
       * Set while the video's first transcript is still being made: the page is then of the text
       * recognised so far (no revision, no speakers, and it may still change), which reaches
       * `recognized_to_seconds`. Absent for a page of the transcript.
       */
      text_so_far: z.object({ recognized_to_seconds: Seconds }).optional(),
    }),
  }),

  get_series: tool({
    title: "Get series",
    description:
      "A course or a multi-part video as a whole (a video's series.series_id): its overview, written from its parts' notes, and its parts in order with their states and notes headings. Start here when the user asks about a whole course or how parts relate; read a part with get_video_context or get_transcript. The overview is written by a model from notes: verify facts in the transcript. max_chars budgets the overview and headings; truncation is explicit. This tool never starts a job.",
    input: z.object({
      series_id: Id,
      max_chars: z.number().int().min(1000).max(20_000).default(8000),
    }),
    output: z.object({
      series_id: Id,
      title: z.string(),
      platform: Platform,
      source_url: z.string().nullable(),
      parts_total: z.number().int().positive().nullable(),
      detail_url: z.string(),
      overview: z.object({
        state: z.enum(["none", "waiting", "writing", "ready", "failed"]),
        markdown: z.string().nullable(),
        stale: z.boolean(),
      }),
      parts: z.array(
        z.object({
          video_id: Id,
          index: z.number().int().positive(),
          title: z.string(),
          duration_seconds: Seconds.nullable(),
          transcript: TranscriptState,
          notes: NotesState,
          /** The `##` headings of its notes, with the time range each covers. */
          headings: z.array(z.string()),
        }),
      ),
      truncated: z.boolean(),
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
      "Request transcription again only when the user asks to retry or redo this video (for example to tell speakers apart). Reuses an active task. Requires a fetchable source or retained audio. It charges the user's speech-recognition service for the whole video again; for a video already transcribed, the new transcript replaces the old one once done and the AI notes are written again from it (notes a person edited are only marked stale), while until then the old transcript and notes stay readable. Read status to diagnose failures; do not automatically retry on a normal read failure.",
    input: z.object({ video_id: Id }),
    output: z.object({ video: McpVideo, reused: z.boolean() }),
  }),

  generate_video_notes: tool({
    title: "Generate video notes",
    description:
      "Generate or regenerate notes only when the user asks. Notes are written automatically after each transcription when an LLM is configured, so a video just transcribed does not need this. Requires a ready transcript and configured LLM; may incur LLM charges. Reuses an active notes task. Regeneration replaces existing notes, including prior manual edits; tell the user this when they request regeneration of edited notes.",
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
      "Wait for the file a user uploads through a link from create_upload_link, then for its transcript. Call it when the user says the file is uploaded: the call holds on while the file arrives and while it is transcribed, and then answers like get_video_status (follow next; with read the first page of the transcript is in the answer). Before a video exists next is wait (the file is arriving: call this again now) or upload (nothing has reached the server: the user still has to choose a file, the page is still taking the sound out of it, or the link is spent; the answer says what to tell them).",
    input: z.object({ link_id: Id, wait_seconds: WaitSeconds.optional() }),
    output: z.object({
      state: z.enum(["open", "used", "expired"]),
      expires_at: IsoDateTime,
      /** A file has started arriving through the link and has not become a video yet. */
      uploading: z.boolean(),
      /** The video made through the link; then the rest is as in `Awaited`. Null before. */
      video: McpVideo.nullable(),
      /** `upload`: nothing more happens until the user uploads; there is nothing to wait for. */
      next: z.enum([...McpNext.options, "upload"]),
      eta_seconds: Seconds.nullable(),
      eta_basis: McpEtaBasis.nullable(),
      transcript: z.object(PageInfo).nullable(),
      text_so_far: Awaited.text_so_far,
    }),
  }),
} as const;

export type McpToolName = keyof typeof mcpTools;

/**
 * Sent in the MCP `initialize` result; tool text is written in Chinese for the same readers.
 * Only what holds across tools belongs here. What one tool does is in its description, and what
 * to do after a call is in the text that call returns: a client may show the model this once, on
 * every request, or (an unpatched DeepTutor) not at all.
 */
export const mcpServer = {
  name: "Verbatim",
  instructions:
    "Verbatim 是用户自己的视频转文字库。用户发来视频链接，或从 App 里复制出来的整段分享文字，就原样交给 transcribe_video；工具返回的文字里凡是写了「下一步」的，照它做。" +
    "原文才是依据：转录完成时随回答给出的那一页和 get_transcript 读到的都是原文，AI 笔记是模型写的概览和目录。引用原话、用到事实和数字、判断是谁说的、出题和判对错之前，先读那一段原文核对，两者不一致时以原文为准。" +
    "说话人编号只区分声音，不代表身份：谁是主持人、谁是嘉宾要结合开场介绍、谁提问谁回答来判断，拿不准就说「说话人 1」；没有标注说话人时照实说，不要替原文认定。" +
    "引用内容时保留 [mm:ss](链接) 时间戳，用户点开就回到视频里的那一刻。",
} as const;
