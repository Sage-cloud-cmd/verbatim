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
 *   videos      what a person added to their library
 *   jobs        work the worker does for a video (the queue lives here and only here)
 *   transcripts / segments   the text, with timestamps, one row per segment
 *   notes       the AI notes, editable by the owner
 *   media_files audio kept for the player and for transcribing again; the text is never deleted
 *   uploads     local files in flight between `POST /api/uploads` and `POST /api/videos`
 *   provider_settings        each person's own ASR / LLM keys, encrypted
 *   worker_heartbeats        liveness for `/api/health`
 *   access_tokens            MCP and extension tokens, stored as SHA-256 only
 *   site_settings            choices an admin makes for the whole site; one row, none = defaults
 *   upload_links             one-time links to add one file to someone's library, stored as SHA-256 only
 *   invites / invite_uses    invitations an admin hands out, and the accounts made through each
 *   deeptutor_accounts       the DeepTutor account Verbatim keeps for a person
 *   sponsored_usage          audio transcribed on the site's keys, per person per month
 * Accounts and sessions are Better Auth's tables (auth-schema.ts).
 * Every timestamp is milliseconds since epoch.
 */

const ms = (name: string) => integer(name, { mode: "timestamp_ms" });

export const videos = sqliteTable(
  "videos",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    platform: text("platform", {
      enum: ["bilibili", "douyin", "xiaoe", "youtube", "web", "upload"],
    }).notNull(),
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
    createdAt: ms("created_at").notNull(),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("videos_owner_source").on(t.userId, t.sourceKey),
    index("videos_owner_created").on(t.userId, t.createdAt),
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
  language: text("language"),
  /** Bumped whenever the segments are replaced; notes remember the revision they were written from. */
  revision: integer("revision").notNull(),
  segmentCount: integer("segment_count").notNull(),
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
      enum: ["dashscope", "siliconflow", "openai_compatible"],
    }).notNull(),
    baseUrl: text("base_url"),
    model: text("model").notNull(),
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
    /**
     * The admin whose provider keys are lent to people without their own (`Sponsorship` in the
     * contract); null = nothing is lent. Cleared when that account goes.
     */
    sponsorUserId: text("sponsor_user_id").references(() => user.id, { onDelete: "set null" }),
    /** Audio minutes each person may transcribe on lent keys per calendar month (UTC). */
    sponsorMonthlyMinutes: integer("sponsor_monthly_minutes"),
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

/**
 * Invitations (`InviteInfo` in the contract): whoever opens the link may create one ordinary
 * account, `max_uses` times in all, until `expires_at` or `revoked_at`. `code_hash` (SHA-256) finds
 * the row; `code_cipher` is the code sealed with the server secret (context `invite:<id>`), kept so
 * the admin page can show the link again. See `invites.ts`.
 */
export const invites = sqliteTable(
  "invites",
  {
    id: text("id").primaryKey(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    codeCipher: text("code_cipher").notNull(),
    note: text("note"),
    maxUses: integer("max_uses").notNull(),
    /** Accounts made through it, counted in the same transaction that makes each one. */
    uses: integer("uses").notNull().default(0),
    createdAt: ms("created_at").notNull(),
    expiresAt: ms("expires_at").notNull(),
    revokedAt: ms("revoked_at"),
  },
  (t) => [uniqueIndex("invites_code").on(t.codeHash), index("invites_created").on(t.createdAt)],
);

/** Which account came through which invitation; gone with either. */
export const inviteUses = sqliteTable(
  "invite_uses",
  {
    inviteId: text("invite_id")
      .notNull()
      .references(() => invites.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    usedAt: ms("used_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.inviteId, t.userId] }),
    uniqueIndex("invite_uses_user").on(t.userId),
  ],
);

/**
 * The DeepTutor account Verbatim keeps for a person (`DeepTutorStatus` in the contract). Its
 * password is random, known only to Verbatim and sealed with the server secret (context
 * `deeptutor:<user id>`): people get in through one-time sign-in links, never by typing it.
 * `role` is the DeepTutor role last set (`admin` or `user`); `mcp_token_id` the Verbatim MCP token
 * wired into that account's own MCP settings. `ready_at` is null until every step has worked;
 * `last_error` says which step did not, without secrets. See `apps/api/src/deeptutor`.
 */
export const deeptutorAccounts = sqliteTable("deeptutor_accounts", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  dtUserId: text("dt_user_id").notNull(),
  dtUsername: text("dt_username").notNull(),
  passwordCipher: text("password_cipher").notNull(),
  role: text("role", { enum: ["admin", "user"] }).notNull(),
  mcpTokenId: text("mcp_token_id"),
  readyAt: ms("ready_at"),
  lastError: text("last_error"),
  createdAt: ms("created_at").notNull(),
  updatedAt: ms("updated_at").notNull(),
});

/**
 * Audio transcribed on the site's keys (`Sponsorship` in the contract): seconds per person per
 * calendar month, UTC (`month` is `YYYY-MM`). Added to when a sponsored transcription finishes.
 */
export const sponsoredUsage = sqliteTable(
  "sponsored_usage",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    seconds: integer("seconds").notNull().default(0),
    updatedAt: ms("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.month] })],
);
