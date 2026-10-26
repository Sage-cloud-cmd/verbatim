import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";

/*
 * One idea per table:
 *   series      a course, or a Bilibili video's parts (分 P), that some of a person's videos belong to, in order
 *   videos      what a person added to their library
 *   jobs        work the worker does for a video (the queue lives here and only here)
 *   transcripts / segments   the text, with timestamps, one row per segment
 *   transcript_so_far        sentences a running transcription has recognised so far; not a transcript
 *   notes       the AI notes, editable by the owner
 *   media_files audio kept for the player and for transcribing again; the text is never deleted
 *   uploads     local files in flight between `POST /api/uploads` and `POST /api/videos`
 *   provider_settings        each person's own ASR / LLM keys, encrypted
 *   worker_heartbeats        liveness for `/api/health`
 *   access_tokens            MCP and extension tokens, stored as SHA-256 only
 *   site_settings            choices an admin makes for the whole site; one row, none = defaults
 *   upload_links             one-time links to add one file to someone's library, stored as SHA-256 only
 * Accounts and sessions are Better Auth's tables (auth-schema.ts).
 * Every timestamp is milliseconds since epoch.
 */

const ms = (name: string) => integer(name, { mode: "timestamp_ms" });

const PLATFORMS = ["bilibili", "douyin", "xiaoe", "xuecheng", "youtube", "web", "upload"] as const;

export const series = sqliteTable(
  "series",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: text("platform", { enum: PLATFORMS }).notNull(),
    /**
     * Stable per source, unique per owner: `bilibili:<bv id lowercase>` for a video's parts,
     * `xiaoe:<appId>:<courseId>`, `xuecheng:<bookId>:<courseId>` for courses.
     */
    sourceKey: text("source_key").notNull(),
    /** The series' own page (the course page, the video's first part), when there is one. */
    sourceUrl: text("source_url"),
    /** What it is called (`seriesShortName` of `sourceTitle`, or the person's own name). */
    title: text("title").notNull(),
    /** The source's full title, as last seen; null when not known. */
    sourceTitle: text("source_title"),
    /** The person renamed it: `sourceTitle` changing leaves `title` alone. */
    titleEdited: integer("title_edited", { mode: "boolean" }).notNull().default(false),
    /** How many parts the source has, as last seen; null when not known. */
    partsTotal: integer("parts_total"),
    /**
     * The overview of the whole series, written by the owner's LLM from its parts' notes
     * (`overview*`). `overviewWantedAt`: a part's notes changed since; the worker writes it again
     * once things have been quiet for a while. `overviewSources`: JSON `{ videoId: notesRevision }`
     * of the notes it was written from, to tell when it is stale.
     */
    overviewMarkdown: text("overview_markdown"),
    overviewModel: text("overview_model"),
    overviewAt: ms("overview_at"),
    overviewSources: text("overview_sources"),
    overviewWantedAt: ms("overview_wanted_at"),
    overviewState: text("overview_state", { enum: ["idle", "running", "failed"] })
      .notNull()
      .default("idle"),
    overviewErrorCode: text("overview_error_code"),
    overviewErrorDetail: text("overview_error_detail"),
    overviewLeaseOwner: text("overview_lease_owner"),
    overviewLeaseExpiresAt: ms("overview_lease_expires_at"),
    createdAt: ms("created_at").notNull(),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("series_owner_source").on(t.userId, t.sourceKey),
    index("series_overview_wanted").on(t.overviewState, t.overviewWantedAt),
  ],
);

export const videos = sqliteTable(
  "videos",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: text("platform", { enum: PLATFORMS }).notNull(),
    sourceUrl: text("source_url"),
    /** Stable per source (e.g. `bilibili:bv1xx:p2`); null for uploads. Unique per owner = dedupe. */
    sourceKey: text("source_key"),
    title: text("title").notNull(),
    titleEdited: integer("title_edited", { mode: "boolean" }).notNull().default(false),
    language: text("language"),
    durationMs: integer("duration_ms"),
    /**
     * Where the cover comes from (the platform's image, or the page cover the extension sent), to
     * fetch it again if it is missing; null when the cover is taken from the media itself or unknown.
     */
    coverSource: text("cover_source"),
    /** When the cover file (`covers/<id>.jpg`) was saved; null while there is none. */
    coverAt: ms("cover_at"),
    /** The series it is a part of, and which (1-based, as the source orders them); else null. */
    seriesId: text("series_id").references(() => series.id, { onDelete: "set null" }),
    seriesIndex: integer("series_index"),
    createdAt: ms("created_at").notNull(),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("videos_owner_source").on(t.userId, t.sourceKey),
    index("videos_owner_created").on(t.userId, t.createdAt),
    index("videos_series").on(t.seriesId, t.seriesIndex),
  ],
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    /** Copied from the video so per-person limits need no join. */
    userId: text("user_id").notNull(),
    kind: text("kind", { enum: ["transcribe", "notes"] }).notNull(),
    state: text("state", {
      enum: ["queued", "running", "succeeded", "failed", "canceled"],
    }).notNull(),
    stage: text("stage", { enum: ["fetching", "transcribing", "generating"] }),
    progress: integer("progress").notNull().default(0),
    /**
     * 0 for what a person asked for one at a time; 1 for lessons of a whole course sent in bulk.
     * Within one person's queue the 0s go first, so a single video sent after a 45-lesson course
     * is not 45th; across people the queue stays fair as before.
     */
    priority: integer("priority").notNull().default(0),
    attempt: integer("attempt").notNull().default(0),
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    /**
     * A running notes job's Markdown written so far, and the model's thinking before it (its
     * latest part when long), for people watching them appear. Both are emptied whenever the job
     * stops running (finished, failed, handed back or taken back).
     */
    draft: text("draft"),
    thinking: text("thinking"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: ms("lease_expires_at"),
    createdAt: ms("created_at").notNull(),
    startedAt: ms("started_at"),
    finishedAt: ms("finished_at"),
  },
  (t) => [
    index("jobs_claim").on(t.state, t.createdAt),
    index("jobs_video").on(t.videoId, t.kind, t.createdAt),
    index("jobs_owner_state").on(t.userId, t.state),
  ],
);

export const transcripts = sqliteTable("transcripts", {
  videoId: text("video_id")
    .primaryKey()
    .references(() => videos.id, { onDelete: "cascade" }),
  origin: text("origin", { enum: ["asr", "platform_subtitles"] }).notNull(),
  engine: text("engine"),
  /**
   * Set when the backup recognizer made this transcript: why the primary was left, in the words
   * its failure carried (欠费, 超时…). Null when the primary made it, and for platform subtitles.
   */
  backupBecause: text("backup_because"),
  /**
   * JSON `[[startMs, endMs], …]`: stretches that held sound but came back without text even after
   * a retry and the backup. Null when nothing is missing.
   */
  gaps: text("gaps"),
  /**
   * Why voices were not told apart although the person asked for it (the separate pass failed,
   * the audio was too long for it…). Null when they were, or were not asked for.
   */
  speakersMissing: text("speakers_missing"),
  language: text("language"),
  /** Bumped whenever the segments are replaced; notes remember the revision they were written from. */
  revision: integer("revision").notNull(),
  segmentCount: integer("segment_count").notNull(),
  /**
   * When the text was stored while voices were still being told apart; null once that has settled
   * and in every other case. Read through `speakersPending`, which stops believing it after a
   * while: a worker that died cannot clear it.
   */
  speakersPendingAt: ms("speakers_pending_at"),
  createdAt: ms("created_at").notNull(),
  updatedAt: ms("updated_at").notNull(),
});

/**
 * Full-text search runs on an FTS5 table over `segments.text` with the `trigram` tokenizer
 * (works for Chinese without word segmentation), kept in sync by triggers in the hand-written
 * migration `drizzle/0001_segments_fts.sql`. Queries shorter than 3 characters fall back to `LIKE`.
 */
export const segments = sqliteTable(
  "segments",
  {
    /** Rowid alias: the external-content FTS index keys on it, and implicit rowids may change on VACUUM. */
    id: integer("id").primaryKey(),
    videoId: text("video_id")
      .notNull()
      .references(() => videos.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    text: text("text").notNull(),
    /** Who is speaking, by voice (see `Speaker` in the contract); null when not told apart. */
    speaker: integer("speaker"),
  },
  (t) => [
    uniqueIndex("segments_video_idx").on(t.videoId, t.idx),
    index("segments_time").on(t.videoId, t.startMs),
  ],
);

/**
 * What a running transcribe job has recognised so far, for reading while the rest is still out:
 * an unbroken run of sentences from the start of the video, `idx` 0, 1, … in order. It is not a
 * transcript: it has no revision, nothing searches, exports or summarises it, and the video's
 * transcript state does not change because of it. See `so-far.ts`, the only reader and writer.
 *
 * It belongs to one attempt at recognising the video (`run`, a number drawn afresh for each; the
 * row at `idx` -1 holds no sentence and says whose the text is before there is any) and goes when
 * that attempt is over: the trigger in `drizzle/0009_transcript_so_far.sql` empties a job's rows
 * whenever the job changes hands or state (finished, failed, handed back, taken back, claimed
 * again), in the same transaction as that change, whoever makes it; deleting the job or its video
 * takes them along.
 */
export const transcriptSoFar = sqliteTable(
  "transcript_so_far",
  {
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    run: integer("run").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    text: text("text").notNull(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.idx] })],
);

export const notes = sqliteTable("notes", {
  videoId: text("video_id")
    .primaryKey()
    .references(() => videos.id, { onDelete: "cascade" }),
  markdown: text("markdown").notNull(),
  revision: integer("revision").notNull(),
  edited: integer("edited", { mode: "boolean" }).notNull().default(false),
  model: text("model"),
  /** Transcript revision these notes were generated from; differs from the current one = stale. */
  transcriptRevision: integer("transcript_revision").notNull(),
  createdAt: ms("created_at").notNull(),
  updatedAt: ms("updated_at").notNull(),
});

export const mediaFiles = sqliteTable("media_files", {
  videoId: text("video_id")
    .primaryKey()
    .references(() => videos.id, { onDelete: "cascade" }),
  /** Relative to the media directory. */
  path: text("path").notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull(),
  /**
   * Written under the retention of the day, but no longer read: expiry follows the retention in
   * force now (`mediaExpiry`), so changing it applies to audio already kept.
   */
  expiresAt: ms("expires_at").notNull(),
  /** When the audio was kept (the transcription finished); expiry counts from here. */
  createdAt: ms("created_at").notNull(),
});

export const uploads = sqliteTable("uploads", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  receivedBytes: integer("received_bytes").notNull().default(0),
  path: text("path").notNull(),
  expiresAt: ms("expires_at").notNull(),
  createdAt: ms("created_at").notNull(),
});

export const providerSettings = sqliteTable(
  "provider_settings",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    slot: text("slot", { enum: ["asr_primary", "asr_backup", "llm"] }).notNull(),
    provider: text("provider", {
      enum: ["dashscope", "siliconflow", "openai_compatible", "volcengine_speech", "elevenlabs"],
    }).notNull(),
    baseUrl: text("base_url"),
    model: text("model").notNull(),
    /**
     * Speech slots on 百炼 only: also tell who speaks when, a second paid pass over the whole
     * audio. Off unless the person turns it on.
     */
    speakers: integer("speakers", { mode: "boolean" }).notNull().default(false),
    /**
     * Speech slots: the last time this slot was refused for its account (欠费, 免费额度用完, Key
     * 无效…) and what was said, for the settings page. Cleared when the slot works again or is
     * saved again.
     */
    refusedDetail: text("refused_detail"),
    refusedAt: ms("refused_at"),
    /** AES-256-GCM, key from the server's secret file. Never returned, never logged. */
    apiKeyCipher: text("api_key_cipher").notNull(),
    keyHint: text("key_hint").notNull(),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.slot] })],
);

export const workerHeartbeats = sqliteTable("worker_heartbeats", {
  workerId: text("worker_id").primaryKey(),
  lastSeenAt: ms("last_seen_at").notNull(),
});

/**
 * Bearer tokens for MCP clients and the browser extension. Only the SHA-256 of a token is kept;
 * the token itself is shown once at creation. At most 5 per kind per person.
 */
export const accessTokens = sqliteTable(
  "access_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["mcp", "extension"] }).notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** The first characters of the token, enough to recognise it in a list. */
    start: text("start").notNull(),
    createdAt: ms("created_at").notNull(),
    /** Written at most once a minute per token. */
    lastUsedAt: ms("last_used_at"),
  },
  (t) => [
    uniqueIndex("access_tokens_hash").on(t.tokenHash),
    index("access_tokens_owner").on(t.userId, t.kind),
  ],
);

/**
 * Site-wide settings, at most one row (`id` 1). Without it every setting is its default; see
 * `settings.ts`, the only reader and writer.
 */
export const siteSettings = sqliteTable(
  "site_settings",
  {
    id: integer("id").primaryKey(),
    /** Days audio is kept after transcription (30, 90 or 180); null keeps it for good. */
    mediaRetentionDays: integer("media_retention_days"),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [check("site_settings_one_row", sql`${t.id} = 1`)],
);

/**
 * One-time upload links (`UploadLinkInfo` in the contract): whoever holds the code may add one file
 * to the owner's library. Only the SHA-256 of the code is kept; the code is shown once. A link is
 * open until `expires_at` or until a video is made through it (`used_at`). See `upload-links.ts`.
 */
export const uploadLinks = sqliteTable(
  "upload_links",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    /** What to upload, as the MCP client put it; also the video's title. */
    title: text("title"),
    /** The upload started through this link last; only it may receive bytes and become the video. */
    uploadId: text("upload_id"),
    /** Set when a video is made through the link: the link is spent, even if the video goes later. */
    usedAt: ms("used_at"),
    videoId: text("video_id").references(() => videos.id, { onDelete: "set null" }),
    createdAt: ms("created_at").notNull(),
    expiresAt: ms("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("upload_links_code").on(t.codeHash),
    index("upload_links_owner").on(t.userId, t.expiresAt),
  ],
);
