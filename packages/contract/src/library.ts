import { z } from "zod";
import { Cursor, Id, IsoDateTime, JobError, Milliseconds, page, Title } from "./common";

/**
 * Where a video came from. `web` is any public audio/video URL; `upload` is a local file;
 * `xuecheng` is a 学丞教育 (ixuecheng.cn) course lesson, by the lesson video's own address.
 */
export const Platform = z.enum([
  "bilibili",
  "douyin",
  "xiaoe",
  "xuecheng",
  "youtube",
  "web",
  "upload",
]);
export type Platform = z.infer<typeof Platform>;

/**
 * Transcript progress. A video has one transcript; `ready` means segments can be read.
 * `position` is the 1-based place in the shared queue, null once a worker holds the job.
 * `fetching.progress` is how much of the audio has arrived (0–100) when the source says how big
 * it is; absent or null when that is unknown (a stream, a link that names no size).
 * `ready.retryFailed` is set when the video was sent to be transcribed again and that attempt
 * failed: the transcript there is to read is the earlier one, untouched, and this says why the
 * new attempt did not finish. Absent while the latest attempt is the one that made the transcript.
 */
export const TranscriptState = z.discriminatedUnion("state", [
  z.object({ state: z.literal("queued"), position: z.number().int().positive().nullable() }),
  z.object({
    state: z.literal("fetching"),
    progress: z.number().int().min(0).max(100).nullable().optional(),
  }),
  z.object({ state: z.literal("transcribing"), progress: z.number().int().min(0).max(100) }),
  z.object({ state: z.literal("ready"), retryFailed: JobError.optional() }),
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

/**
 * Where a video stands in a series — a course, or a Bilibili video's parts (分 P) — that it was
 * added as part of. The series is one thing in the library (`SeriesSummary`, `getSeries`).
 */
export const SeriesRef = z.object({
  id: Id,
  title: z.string(),
  /** 1-based place in the series, as the source orders its parts. */
  index: z.number().int().positive(),
  /** How many parts the source has, as last seen; null when not known. */
  total: z.number().int().positive().nullable(),
});
export type SeriesRef = z.infer<typeof SeriesRef>;

export const VideoSummary = z.object({
  id: Id,
  title: z.string(),
  platform: Platform,
  sourceUrl: z.url().nullable(),
  durationMs: Milliseconds.nullable(),
  createdAt: IsoDateTime,
  /** Last successful transcript save, independent of when the video was added. */
  transcribedAt: IsoDateTime.nullable().optional(),
  /**
   * The revision of the transcript there is to read, null while there is none. A page that knows
   * it can ask for the transcript by revision (`TranscriptQuery.expectedRevision`), which the
   * browser may then keep for good: a revision's segments never change.
   */
  transcriptRevision: z.number().int().positive().nullable().optional(),
  transcript: TranscriptState,
  notes: NotesState,
  /** The video's cover, served by Verbatim itself (`getCover`); null while there is none. */
  coverUrl: CoverPath.nullable(),
  /** The series it is a part of; null (or absent) for a video on its own. */
  series: SeriesRef.nullable().optional(),
});
export type VideoSummary = z.infer<typeof VideoSummary>;

export const TranscriptOrigin = z.enum(["asr", "platform_subtitles"]);
export type TranscriptOrigin = z.infer<typeof TranscriptOrigin>;

export const VideoDetail = VideoSummary.extend({
  language: z.string().nullable(),
  transcriptInfo: z
    .object({
      origin: TranscriptOrigin,
      /** e.g. "dashscope/qwen-audio-3.1-asr-flash"; null for platform subtitles. */
      engine: z.string().nullable(),
      /**
       * Set when the backup recognizer made this transcript: why the primary was left (欠费,
       * 超时…), in plain words. Absent or null when the primary made it.
       */
      backupBecause: z.string().nullable().optional(),
      /**
       * Stretches of the audio that held sound but came back without text, even after a retry
       * and the backup recognizer (a refused chunk, an empty answer). The transcript simply has
       * nothing there; this is how a reader learns that minutes are missing. Absent or empty when
       * nothing is missing.
       */
      gaps: z
        .array(z.object({ startMs: Milliseconds, endMs: Milliseconds }))
        .max(200)
        .optional(),
      /**
       * Set when voices were to be told apart (the person turned it on) but the transcript has
       * none: why, in plain words (the separate pass failed, the audio was too long for it…).
       * Absent or null in every other case.
       */
      speakersMissing: z.string().nullable().optional(),
      segmentCount: z.number().int().nonnegative(),
      revision: z.number().int().positive(),
      updatedAt: IsoDateTime.optional(),
      /**
       * True while voices are still being told apart (百炼 does that in a separate, slower pass
       * that the text no longer waits for). The transcript is complete and readable; if two or
       * more voices are found its segments are replaced once more, each with its `speaker`, and
       * `revision` goes up. Absent or false in every other case.
       */
      speakersPending: z.boolean().optional(),
    })
    .nullable(),
  /**
   * Whether `GET /api/videos/:id/media` can serve audio for the player. `expiresAt` is null while
   * the site keeps audio for good (`Limits.mediaRetentionDays`). Audio also goes when its owner or
   * an admin clears it; text never expires.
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
export const LibrarySort = z.enum(["newest", "oldest", "longest", "recent_transcript"]);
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
  platform: Platform.optional(),
  transcriptState: z.enum(["queued", "fetching", "transcribing", "ready", "failed"]).optional(),
  dateField: z.enum(["added", "transcribed"]).default("added"),
  /** Inclusive lower and exclusive upper date bounds. */
  after: IsoDateTime.optional(),
  before: IsoDateTime.optional(),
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

/** Renaming a series; an empty name goes back to the one taken from the source. */
export const PatchSeriesRequest = z.object({ title: z.string().trim().max(200) });

// ---------------------------------------------------------------- upload links

/**
 * A one-time link that lets whoever opens it add one file to its owner's library without signing
 * in. DeepTutor hands it out (MCP `create_upload_link`) when the person has a file the server
 * cannot fetch for them: a video saved from Douyin, a screen recording of a 小鹅通 course. The
 * link is `<origin>/u#<code>`: the code stays in the fragment, so it never reaches a server log,
 * and the page sends it in `UPLOAD_LINK_HEADER` (access `upload_link`). The code is shown once,
 * stored hashed, open for `UPLOAD_LINK_TTL_HOURS` and spent by the first video made through it.
 */
export const UPLOAD_LINK_HEADER = "x-verbatim-upload-link";
export const UPLOAD_LINK_TTL_HOURS = 24;
/** 32 random bytes, base64url. */
export const UploadLinkCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const UploadLinkState = z.enum(["open", "used", "expired"]);
export type UploadLinkState = z.infer<typeof UploadLinkState>;

/** What the upload page may know: never the owner's account, only what this link is for. */
export const UploadLinkInfo = z.object({
  state: UploadLinkState,
  /** What to upload, as DeepTutor put it (e.g. the Douyin video's title); also the video's title. */
  title: Title.nullable(),
  expiresAt: IsoDateTime,
  maxUploadBytes: z.number().int().positive(),
  /** The video this link made, once used. */
  video: z.object({ title: z.string(), transcript: TranscriptState }).nullable(),
});
export type UploadLinkInfo = z.infer<typeof UploadLinkInfo>;

/** Step 3 through a link: steps 1 and 2 are `uploadLinkCreateUpload` and its `putPath`. */
export const UploadLinkVideoRequest = z.object({ uploadId: Id, title: Title.optional() });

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
  /**
   * Up to 10 000: more than the longest video allowed holds, so a page can read a whole
   * transcript in one request instead of one round trip per thousand segments.
   */
  limit: z.coerce.number().int().min(1).max(10_000).default(500),
  /**
   * The revision the caller means to read: `conflict` when the transcript has moved on. An answer
   * to a request that names its revision can be cached for good.
   */
  expectedRevision: z.coerce.number().int().positive().optional(),
});
export type TranscriptQuery = z.infer<typeof TranscriptQuery>;

export const TranscriptPage = z.object({
  segments: z.array(Segment),
  totalSegments: z.number().int().nonnegative(),
  revision: z.number().int().positive().nullable().optional(),
  nextCursor: Cursor.nullable(),
});
export type TranscriptPage = z.infer<typeof TranscriptPage>;

/** `after`: the `next` of the caller's last answer; left out for the first request. */
export const TextSoFarQuery = z.object({
  after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
});
export type TextSoFarQuery = z.infer<typeof TextSoFarQuery>;

/**
 * What has been recognised of a video so far, while its transcription is still running
 * (`transcript.state` is `transcribing`): sentences from the start of the video, in order and
 * without a gap, to read in the meantime. The first minutes are there long before the last.
 *
 * It is not the transcript. It has no revision and no speakers, nothing searches, exports or
 * summarises it, and the video's state does not change because of it. It ends with the attempt
 * that produced it: when the transcript is stored (`transcriptRevision` then says so: read that
 * instead), and equally when the transcription fails or starts over. It is then simply empty.
 *
 * Read it in steps: each answer holds the sentences after the position the caller sent (`after`)
 * and the position to send next. A position is not a count and means nothing to the caller.
 * `fromStart` says whether `segments` continue what the caller holds (false) or are the text
 * from its beginning (true): on the first request, and when the text the caller held is gone and
 * another has begun (the backup recognizer took over). Then the caller drops what it held.
 */
export const TextSoFar = z.object({
  /** In order; `index` counts from the start of the text so far. Never with a `speaker`. */
  segments: z.array(Segment),
  /** Send as `after` to get what comes next. 0 while there is nothing. */
  next: z.number().int().nonnegative(),
  fromStart: z.boolean(),
  /** Where the last sentence the caller now holds ends; 0 while there is nothing. */
  coveredMs: Milliseconds,
  /** The video's length when it is known (it is, once its audio is fetched). */
  durationMs: Milliseconds.nullable(),
  /**
   * The revision of the transcript the video has, null while it has none. With no `segments`
   * left, this is how a caller tells the two ways the text can end: a number, and the transcript
   * has taken its place (keep what is on screen until that is read); null, and the attempt was
   * given up (what is on screen goes).
   */
  transcriptRevision: z.number().int().positive().nullable(),
});
export type TextSoFar = z.infer<typeof TextSoFar>;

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
  videoId: Id.optional(),
  cursor: Cursor.optional(),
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
  /** As on `VideoSummary`: the series the video is a part of; null (or absent) for one on its own. */
  series: SeriesRef.nullable().optional(),
  match: z.enum(["title", "transcript"]),
  /** Revision that the search evidence was read from; null for title matches. */
  transcriptRevision: z.number().int().positive().nullable().optional(),
  /** Where the match starts in the video; null for title matches. */
  startMs: Milliseconds.nullable(),
  snippet: z.string(),
});
export type SearchHit = z.infer<typeof SearchHit>;

/**
 * `hits`: without `videoId`, pages take turns across videos (a video's best few matches, then the
 * next video's), so one video with many matches cannot fill the first page on its own.
 * `videos`: present when the search is not limited to one video — every video with a match and
 * how many matches it has, most first (at most 50), so a reader sees at once how far a topic
 * reaches. Absent when `videoId` is given.
 */
export const SearchResult = z.object({
  hits: z.array(SearchHit),
  total: z.number().int().nonnegative().optional(),
  nextCursor: Cursor.nullable().optional(),
  videos: z
    .array(
      z.object({
        videoId: Id,
        title: z.string(),
        hits: z.number().int().positive(),
      }),
    )
    .max(50)
    .optional(),
});
export type SearchResult = z.infer<typeof SearchResult>;

// ---------------------------------------------------------------- series

/** A series as one thing in the library: what it is and how far its parts are. */
export const SeriesSummary = z.object({
  id: Id,
  /** What it is called: the head of the source's title (core's `seriesShortName`), or the person's own name for it. */
  title: z.string(),
  /** The source's full title (the course or video page's), when known and not the same as `title`. */
  sourceTitle: z.string().nullable().optional(),
  /** The person renamed it; the source's title no longer changes `title`. */
  titleEdited: z.boolean().optional(),
  platform: Platform,
  sourceUrl: z.url().nullable(),
  /** How many parts the source has, as last seen; null when not known. */
  partsTotal: z.number().int().positive().nullable(),
  /** The person's videos in it: all, readable, queued or under way, failed. */
  parts: z.object({
    inLibrary: z.number().int().nonnegative(),
    ready: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }),
  /** The known lengths of the parts in the library, added up; null when none is known. */
  durationMs: Milliseconds.nullable(),
  /** The cover of its first part that has one; null when none has. */
  coverUrl: CoverPath.nullable(),
  /** When its first part was added, and its latest. */
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SeriesSummary = z.infer<typeof SeriesSummary>;

/**
 * One thing the library page shows: a video on its own, or a series standing for its parts.
 */
export const LibraryItem = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("video"), video: VideoSummary }),
  z.object({ kind: z.literal("series"), series: SeriesSummary }),
]);
export type LibraryItem = z.infer<typeof LibraryItem>;

/**
 * `listVideos` as the library page shows it: a series' parts folded into one item, which a
 * category or filter shows when any of its parts would be shown, and which sorts as its parts
 * do (`newest` by its latest part, `oldest` by its first, `longest` by its whole length,
 * `recent_transcript` by its latest transcription). Under `active` and `failed` nothing is
 * folded: those list the very videos to look at. `total` counts items.
 */
export const LibraryItemsPage = page(LibraryItem).extend({
  total: z.number().int().nonnegative(),
});
export type LibraryItemsPage = z.infer<typeof LibraryItemsPage>;

/**
 * The overview of a whole series, written by the person's LLM from its parts' notes: a few
 * sentences on what the series covers, then one line per part. `none`: no part has notes yet, or
 * no LLM is set up (`error` says which); `waiting`: parts' notes changed and it will be written
 * (again) shortly; `writing`; `ready`; `failed` (`error` says why). `stale`: the notes it was
 * written from have changed since.
 */
export const SeriesOverview = z.object({
  state: z.enum(["none", "waiting", "writing", "ready", "failed"]),
  markdown: z.string().nullable(),
  stale: z.boolean(),
  updatedAt: IsoDateTime.nullable(),
  model: z.string().nullable(),
  error: z.string().nullable(),
});
export type SeriesOverview = z.infer<typeof SeriesOverview>;

/** A series with its parts in the library, in order, each with its notes to read one after another. */
export const SeriesDetail = z.object({
  series: SeriesSummary,
  overview: SeriesOverview,
  parts: z.array(
    z.object({
      index: z.number().int().positive(),
      video: VideoSummary,
      /** Its notes as they are now; null while there are none. */
      notes: z
        .object({
          markdown: z.string(),
          revision: z.number().int().positive(),
          edited: z.boolean(),
          stale: z.boolean(),
        })
        .nullable(),
    }),
  ),
});
export type SeriesDetail = z.infer<typeof SeriesDetail>;
