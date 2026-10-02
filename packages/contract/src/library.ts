import { z } from "zod";
import { Cursor, Id, IsoDateTime, JobError, Milliseconds, page, Title } from "./common";

/** Where a video came from. `web` is any public audio/video URL; `upload` is a local file. */
export const Platform = z.enum(["bilibili", "douyin", "xiaoe", "youtube", "web", "upload"]);
export type Platform = z.infer<typeof Platform>;

/**
 * Transcript progress. A video has one transcript; `ready` means segments can be read.
 * `position` is the 1-based place in the shared queue, null once a worker holds the job.
 */
export const TranscriptState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("queued"), position: z.number().int().positive().nullable() }),
  z.object({ state: z.literal("fetching") }),
  z.object({ state: z.literal("transcribing"), progress: z.number().int().min(0).max(100) }),
  z.object({ state: z.literal("ready") }),
  z.object({ state: z.literal("failed"), error: JobError }),
]);
export type TranscriptState = z.infer<typeof TranscriptState>;

/**
 * AI notes progress, independent of the transcript.
 * `waiting`: transcript not ready yet. `unconfigured`: the owner has no LLM key.
 * `none`: transcript ready and an LLM is configured, but no notes exist yet (e.g. the key was
 * added afterwards); `regenerateNotes` creates them.
 * While a regeneration runs the previous notes stay readable.
 */
export const NotesState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("waiting") }),
  z.object({ state: z.literal("unconfigured") }),
  z.object({ state: z.literal("none") }),
  z.object({ state: z.literal("queued") }),
  z.object({ state: z.literal("generating"), progress: z.number().int().min(0).max(100) }),
  z.object({ state: z.literal("ready"), edited: z.boolean(), stale: z.boolean() }),
  z.object({ state: z.literal("failed"), error: JobError }),
]);
export type NotesState = z.infer<typeof NotesState>;

/**
 * Where a video's cover is served: `/api/videos/<id>/cover?v=<when it was saved>`, same-origin.
 * Covers are copied to the server when a video is fetched or imported (the platform's cover, a
 * frame of the video, or an audio file's embedded artwork), so the page never loads another
 * site's image and an expiring signed link stays usable.
 */
export const CoverPath = z.string().regex(/^\/api\/videos\/[^/?#]+\/cover\?v=\d+$/);

export const VideoSummary = z.object({
  id: Id,
  title: z.string(),
  platform: Platform,
  sourceUrl: z.url().nullable(),
  durationMs: Milliseconds.nullable(),
  createdAt: IsoDateTime,
  transcript: TranscriptState,
  notes: NotesState,
  /** The video's cover, served by Verbatim itself (`getCover`); null while there is none. */
  coverUrl: CoverPath.nullable(),
});
export type VideoSummary = z.infer<typeof VideoSummary>;

export const TranscriptOrigin = z.enum(["asr", "platform_subtitles"]);
export type TranscriptOrigin = z.infer<typeof TranscriptOrigin>;

export const VideoDetail = VideoSummary.extend({
  language: z.string().nullable(),
  transcriptInfo: z
    .object({
      origin: TranscriptOrigin,
      /** e.g. "dashscope/qwen-audio-3.0-asr-flash"; null for platform subtitles. */
      engine: z.string().nullable(),
      segmentCount: z.number().int().nonnegative(),
      revision: z.number().int().positive(),
    })
    .nullable(),
  /**
   * Whether `GET /api/videos/:id/media` can serve audio for the player. `expiresAt` is null while
   * the server keeps audio for good (`Limits.mediaRetentionDays`); text never expires.
   */
  media: z.object({ available: z.boolean(), expiresAt: IsoDateTime.nullable() }),
  /**
   * Whether `retryVideo` can get the audio again: the server fetches Bilibili and public links
   * itself; uploads and extension imports need the original or the audio Verbatim kept.
   */
  transcribeAgain: z.boolean(),
  /**
   * While `notes.state` is `generating`: the Markdown written so far, for watching it appear.
   * Null before the model starts writing (reading a long transcript, thinking) and in every other
   * state. Not shown to MCP clients.
   */
  notesDraft: z.string().max(40_000).nullable(),
  /**
   * While `notes.state` is `generating` and the model reasons before writing: its reasoning so
   * far (the latest part when long), shown greyed and collapsible. Null in every other state and
   * for models that do not reason. Not shown to MCP clients.
   */
  notesThinking: z.string().max(40_000).nullable(),
});
export type VideoDetail = z.infer<typeof VideoDetail>;

/** `total`: how many videos the category holds, across all pages. */
export const VideoPage = page(VideoSummary).extend({ total: z.number().int().nonnegative() });
export type VideoPage = z.infer<typeof VideoPage>;

/** Newest first, oldest first, or longest first (unknown lengths last). */
export const LibrarySort = z.enum(["newest", "oldest", "longest"]);
export type LibrarySort = z.infer<typeof LibrarySort>;

/**
 * One hashtag a title ends with (`#家庭教育`), as `splitHashtags` in core finds it: the `#` and
 * no spaces or further `#`.
 */
export const Hashtag = z.string().regex(/^#[^\s#]{1,100}$/);

/**
 * Which videos to list: `active` — transcript or notes queued or running; `failed` — transcript
 * or notes failed; `untagged` — no hashtag at the end of the title; or one hashtag. All when absent.
 */
export const LibraryCategory = z.union([z.enum(["active", "failed", "untagged"]), Hashtag]);
export type LibraryCategory = z.infer<typeof LibraryCategory>;

export const ListVideosQuery = z.object({
  cursor: Cursor.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  category: LibraryCategory.optional(),
  /** A cursor only continues the order it was made in. */
  sort: LibrarySort.default("newest"),
});
export type ListVideosQuery = z.infer<typeof ListVideosQuery>;

/**
 * How many videos each category holds, for the category bar: counts over the whole library,
 * whatever is being listed. Hashtags most videos first, then in title order.
 */
export const LibraryCategories = z.object({
  total: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  untagged: z.number().int().nonnegative(),
  tags: z.array(z.object({ tag: Hashtag, count: z.number().int().positive() })),
});
export type LibraryCategories = z.infer<typeof LibraryCategories>;

// ---------------------------------------------------------------- submit

export const CreateVideoRequest = z.discriminatedUnion("kind", [
  /** `url` may be pasted share text; the server picks the first link it recognises. */
  z.object({ kind: z.literal("url"), url: z.string().trim().min(1).max(2000) }),
  z.object({ kind: z.literal("upload"), uploadId: Id, title: Title.optional() }),
]);
export type CreateVideoRequest = z.infer<typeof CreateVideoRequest>;

/** `reused`: the owner already had this source, so the existing video is returned untouched. */
export const CreateVideoResponse = z.object({ video: VideoSummary, reused: z.boolean() });
export type CreateVideoResponse = z.infer<typeof CreateVideoResponse>;

/** Step 1 of a local upload. Step 2 is `PUT putPath` with the raw bytes; step 3 is `CreateVideoRequest{kind:"upload"}`. */
export const CreateUploadRequest = z.object({
  filename: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive(),
  contentType: z.string().min(1).max(100),
});
export const CreateUploadResponse = z.object({
  uploadId: Id,
  /** Same-origin path, e.g. `/api/uploads/<id>`. */
  putPath: z.string().startsWith("/"),
  expiresAt: IsoDateTime,
});

export const PatchVideoRequest = z.object({ title: Title });

// ---------------------------------------------------------------- transcript

/**
 * Who is speaking, told apart by voice: 0, 1, … in order of first appearance in the video. Only
 * set when recognition found two or more speakers; the number says nothing about who they are.
 */
export const Speaker = z.number().int().nonnegative().max(99);

export const Segment = z.object({
  index: z.number().int().nonnegative(),
  startMs: Milliseconds,
  endMs: Milliseconds,
  text: z.string(),
  speaker: Speaker.optional(),
});
export type Segment = z.infer<typeof Segment>;

/** A segment as produced by ASR or sent by the extension, before it is numbered. */
export const SegmentInput = Segment.omit({ index: true }).extend({ text: z.string().max(5000) });
export type SegmentInput = z.infer<typeof SegmentInput>;

export const TranscriptQuery = z.object({
  fromMs: z.coerce.number().int().nonnegative().optional(),
  toMs: z.coerce.number().int().nonnegative().optional(),
  cursor: Cursor.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type TranscriptQuery = z.infer<typeof TranscriptQuery>;

export const TranscriptPage = z.object({
  segments: z.array(Segment),
  totalSegments: z.number().int().nonnegative(),
  nextCursor: Cursor.nullable(),
});
export type TranscriptPage = z.infer<typeof TranscriptPage>;

export const ExportFormat = z.enum(["md", "srt", "vtt", "txt"]);
export type ExportFormat = z.infer<typeof ExportFormat>;
export const ExportQuery = z.object({ format: ExportFormat });

// ---------------------------------------------------------------- notes

export const Notes = z.object({
  markdown: z.string(),
  revision: z.number().int().positive(),
  /** A person changed the text after the AI wrote it. */
  edited: z.boolean(),
  /** The LLM that wrote the latest AI version, e.g. "deepseek-chat". */
  model: z.string().nullable(),
  /** The transcript changed since these notes were written. */
  stale: z.boolean(),
  updatedAt: IsoDateTime,
});
export type Notes = z.infer<typeof Notes>;

/**
 * An earlier version of a video's notes, kept when something replaced it: an edit, a
 * regeneration, or notes rewritten after a new transcript. The newest 30 per video are kept; they
 * go with the video. Restoring one is an ordinary `updateNotes` with its text.
 */
export const NotesVersion = z.object({
  revision: z.number().int().positive(),
  /** A person had changed this version after the AI wrote it. */
  edited: z.boolean(),
  /** The LLM that wrote it (the AI version an edit started from). */
  model: z.string().nullable(),
  /** When this version was written. */
  writtenAt: IsoDateTime,
  /** When it was replaced. */
  replacedAt: IsoDateTime,
  /** Its length in characters. */
  length: z.number().int().nonnegative(),
});
export type NotesVersion = z.infer<typeof NotesVersion>;

/** Newest first. */
export const NotesVersionList = z.object({ versions: z.array(NotesVersion) });
export type NotesVersionList = z.infer<typeof NotesVersionList>;

export const NotesVersionDetail = NotesVersion.extend({ markdown: z.string() });
export type NotesVersionDetail = z.infer<typeof NotesVersionDetail>;

/** Optimistic edit: fails with `conflict` when `baseRevision` is no longer current. */
export const UpdateNotesRequest = z.object({
  markdown: z.string().max(200_000),
  baseRevision: z.number().int().positive(),
});
export type UpdateNotesRequest = z.infer<typeof UpdateNotesRequest>;

// ---------------------------------------------------------------- search

export const SearchQuery = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchHit = z.object({
  videoId: Id,
  title: z.string(),
  platform: Platform,
  /** Lets clients build `timestampLink(platform, sourceUrl, startMs)` without another request. */
  sourceUrl: z.url().nullable(),
  /** As on `VideoSummary`. */
  coverUrl: CoverPath.nullable(),
  match: z.enum(["title", "transcript"]),
  /** Where the match starts in the video; null for title matches. */
  startMs: Milliseconds.nullable(),
  snippet: z.string(),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const SearchResult = z.object({ hits: z.array(SearchHit) });
export type SearchResult = z.infer<typeof SearchResult>;
