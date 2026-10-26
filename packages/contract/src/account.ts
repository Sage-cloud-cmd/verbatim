import { z } from "zod";
import { Id, IsoDateTime, Milliseconds } from "./common";

export const Role = z.enum(["admin", "member"]);
export type Role = z.infer<typeof Role>;

export const Me = z.object({ id: Id, email: z.email(), name: z.string(), role: Role });
export type Me = z.infer<typeof Me>;

// ---------------------------------------------------------------- provider keys (each person pays for their own usage)

/**
 * `asr_backup` runs only when `asr_primary` fails. Notes need `llm`; without it notes stay
 * `unconfigured`. The settings page shows the two speech slots as one ordered list (先用, 兜底).
 */
export const ProviderSlot = z.enum(["asr_primary", "asr_backup", "llm"]);
export type ProviderSlot = z.infer<typeof ProviderSlot>;

/**
 * `dashscope` = 阿里云百炼, `siliconflow` = 硅基流动, `openai_compatible` = any OpenAI-style endpoint,
 * `volcengine_speech` = 火山引擎豆包语音 (speech only), `elevenlabs` = ElevenLabs (speech only).
 */
export const ProviderKind = z.enum([
  "dashscope",
  "siliconflow",
  "openai_compatible",
  "volcengine_speech",
  "elevenlabs",
]);
export type ProviderKind = z.infer<typeof ProviderKind>;

export const ModelId = z.string().regex(/^[\x20-\x7e]{1,100}$/);

export const ProviderDraft = z.object({
  provider: ProviderKind,
  /** Required for `openai_compatible`; ignored for the named providers. */
  baseUrl: z.url().nullable(),
  model: ModelId,
  /** Omit to keep the stored key. A stored key is reused only while provider and baseUrl are unchanged. */
  apiKey: z.string().min(1).max(500).optional(),
  /**
   * With no `apiKey` and no stored key to keep: use the key stored in that slot (one key per
   * vendor, not per slot). Honoured only while that slot's provider and baseUrl equal this draft's.
   */
  keyFrom: ProviderSlot.optional(),
  /**
   * Speech slots on 百炼 only: also tell who speaks when (a second paid pass over the audio).
   * Left out, or on any other slot or provider, it is off.
   */
  speakers: z.boolean().optional(),
});
export type ProviderDraft = z.infer<typeof ProviderDraft>;

/** Listing models happens before a model is chosen. */
export const ProviderModelsRequest = ProviderDraft.omit({ model: true });
export type ProviderModelsRequest = z.infer<typeof ProviderModelsRequest>;

/** The stored key is never returned; `keyHint` is its last four characters. */
export const ProviderSetting = z.object({
  slot: ProviderSlot,
  provider: ProviderKind,
  baseUrl: z.url().nullable(),
  model: ModelId,
  /** Whether this speech slot also tells who speaks when; always false where that is not offered. */
  speakers: z.boolean(),
  /**
   * Speech slots: when this slot was last refused for its account (欠费, 免费额度用完, Key 无效…)
   * and what was said. Null once it has worked again or been saved again.
   */
  refused: z.object({ detail: z.string(), at: IsoDateTime }).nullable(),
  keyHint: z.string().nullable(),
  updatedAt: IsoDateTime,
});
export type ProviderSetting = z.infer<typeof ProviderSetting>;

export const ProviderSettings = z.object({ slots: z.array(ProviderSetting) });
export type ProviderSettings = z.infer<typeof ProviderSettings>;

/**
 * Why a settings-page call to the provider (connection test or model list) did not work. The
 * provider refusing is an answer, not a server error: these come back with HTTP 200.
 */
export const ProviderTestFailure = z.enum([
  "auth_failed",
  "quota_exceeded",
  "not_found",
  "timeout",
  "unreachable",
  "invalid_response",
]);
export type ProviderTestFailure = z.infer<typeof ProviderTestFailure>;

/**
 * A settings-page call that did not work. `providerMessage`: the provider's own error sentence
 * (key cut out, one line, at most 200 characters), shown to the person who just ran the call and
 * never stored or logged.
 */
export const ProviderRefusal = z.object({
  ok: z.literal(false),
  reason: ProviderTestFailure,
  providerMessage: z.string().max(200).optional(),
});
export type ProviderRefusal = z.infer<typeof ProviderRefusal>;

/**
 * Present when the typed OpenAI-compatible address answered like a web page and the same address
 * plus `/v1` answered like an API. The page switches its address field to it before saving.
 */
const CorrectedBaseUrl = z.url().optional();

/** A test answers within 20 seconds. `modelMissing`: the key works but the provider does not list this model. */
export const ProviderTestResult = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    modelMissing: z.boolean(),
    /**
     * What the provider answered the test with: the words it heard in the test clip (speech) or
     * its reply (notes model). Absent or empty when there is nothing to show.
     */
    heard: z.string().max(400).optional(),
    baseUrl: CorrectedBaseUrl,
  }),
  ProviderRefusal,
]);
export type ProviderTestResult = z.infer<typeof ProviderTestResult>;

/** `filtered`: the list was narrowed to models that fit the slot (speech vs chat). */
export const ModelList = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    models: z.array(ModelId),
    filtered: z.boolean(),
    baseUrl: CorrectedBaseUrl,
  }),
  ProviderRefusal,
]);
export type ModelList = z.infer<typeof ModelList>;

// ---------------------------------------------------------------- access tokens

/** `mcp`: DeepTutor, Claude and other AI tools. `extension`: the browser extension. */
export const TokenKind = z.enum(["mcp", "extension"]);
export type TokenKind = z.infer<typeof TokenKind>;

export const TokenInfo = z.object({
  id: Id,
  name: z.string(),
  kind: TokenKind,
  /** The first characters of the token, enough to recognise it. */
  start: z.string(),
  createdAt: IsoDateTime,
  lastUsedAt: IsoDateTime.nullable(),
});
export type TokenInfo = z.infer<typeof TokenInfo>;

export const TokenList = z.object({ tokens: z.array(TokenInfo) });

/** At most 5 tokens per kind per person. */
export const CreateTokenRequest = z.object({
  name: z.string().trim().min(1).max(50),
  kind: TokenKind,
});
/** `token` is shown exactly once. */
export const CreateTokenResponse = z.object({ token: z.string(), info: TokenInfo });

/**
 * Web page ↔ extension, over `window.postMessage` on the Verbatim origin. The extension's content
 * script on that origin relays to its background worker; no `externally_connectable` is needed.
 * The page sends `ping` to learn whether the extension is installed and paired, and `pair` right
 * after creating an `extension` token. The extension never hands a token back to the page.
 */
export const PageToExtension = z.discriminatedUnion("type", [
  z.object({ type: z.literal("verbatim.ping") }),
  z.object({ type: z.literal("verbatim.pair"), token: z.string() }),
]);
export type PageToExtension = z.infer<typeof PageToExtension>;

export const ExtensionToPage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("verbatim.present"), paired: z.boolean(), version: z.string() }),
  z.object({ type: z.literal("verbatim.pair_result"), ok: z.boolean() }),
]);
export type ExtensionToPage = z.infer<typeof ExtensionToPage>;

/**
 * The extension download the site serves as a static file next to the web build
 * (`deploy/pack-extension.ts` writes it on every release). The install page offers `file`; the
 * extension and the page compare `version` with the installed one to say an update is out. Being
 * static, a missing file comes back as the page's HTML: always `safeParse`.
 */
export const EXTENSION_RELEASE_PATH = "/downloads/extension.json";
export const ExtensionRelease = z.object({
  /** The manifest version: one to four dot-separated integers. */
  version: z.string().regex(/^\d+(\.\d+){0,3}$/),
  /** Same-origin path of the zip, e.g. `/downloads/verbatim-extension-0.2.3.zip`. */
  file: z.string().regex(/^\/downloads\/[\w.-]+\.zip$/),
  /** Bytes. */
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  releasedAt: IsoDateTime,
});
export type ExtensionRelease = z.infer<typeof ExtensionRelease>;

// ---------------------------------------------------------------- admin

export const AdminUser = z.object({
  id: Id,
  email: z.email(),
  name: z.string(),
  role: Role,
  disabled: z.boolean(),
  createdAt: IsoDateTime,
});
export type AdminUser = z.infer<typeof AdminUser>;

export const AdminUserList = z.object({ users: z.array(AdminUser) });
export const Password = z.string().min(10).max(200);
export const CreateUserRequest = z.object({
  email: z.email(),
  name: z.string().trim().min(1).max(50),
  password: Password,
});
export const UpdateUserRequest = z.object({
  role: Role.optional(),
  disabled: z.boolean().optional(),
});
export const SetPasswordRequest = z.object({ password: Password });

// ---------------------------------------------------------------- system

/**
 * How many days a video's audio is kept after it was transcribed (for the player and for
 * transcribing again); null keeps it for good. One setting for the whole site, chosen by an admin;
 * 30 days until one does. Text, notes and covers are never deleted by it.
 */
export const MediaRetentionDays = z
  .union([z.literal(30), z.literal(90), z.literal(180)])
  .nullable();
export type MediaRetentionDays = z.infer<typeof MediaRetentionDays>;

export const Limits = z.object({
  maxUploadBytes: z.number().int().positive(),
  maxDurationMs: Milliseconds,
  maxActiveJobsPerUser: z.number().int().positive(),
  mediaRetentionDays: MediaRetentionDays,
});
export type Limits = z.infer<typeof Limits>;

/**
 * Kept audio deleted on request. `skipped`: videos left alone because they were being
 * transcribed at that moment.
 */
export const MediaCleared = z.object({
  files: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});
export type MediaCleared = z.infer<typeof MediaCleared>;

/** One person's footprint on the server. Audio counts kept audio and not-yet-transcribed originals. */
export const StorageUse = z.object({
  videos: z.number().int().nonnegative(),
  audioFiles: z.number().int().nonnegative(),
  audioBytes: z.number().int().nonnegative(),
});
export type StorageUse = z.infer<typeof StorageUse>;

export const MyStorage = StorageUse.extend({ mediaRetentionDays: MediaRetentionDays });
export type MyStorage = z.infer<typeof MyStorage>;

export const UpdateSiteSettingsRequest = z.object({ mediaRetentionDays: MediaRetentionDays });
export type UpdateSiteSettingsRequest = z.infer<typeof UpdateSiteSettingsRequest>;

/**
 * The off-site copy of the database, the key file and the covers, made daily by
 * `deploy/backup.ts`. `off`: not set up. `ok`: the last copy is under 36 hours old. `late`: no
 * copy for 36 hours, though none failed (the timer is not running). `failing`: the latest attempt
 * failed; `error` says why, without addresses or keys.
 */
export const OffsiteBackup = z.object({
  health: z.enum(["off", "ok", "late", "failing"]),
  lastSuccessAt: IsoDateTime.nullable(),
  lastAttemptAt: IsoDateTime.nullable(),
  /** Size of the last copy uploaded, encrypted. */
  bytes: z.number().int().nonnegative().nullable(),
  error: z.string().max(500).nullable(),
});
export type OffsiteBackup = z.infer<typeof OffsiteBackup>;

/** What the admin page shows about the server itself: disk use, how long audio stays, backups. */
export const SystemStatus = z.object({
  storage: z.object({
    audioBytes: z.number().int().nonnegative(),
    audioFiles: z.number().int().nonnegative(),
    coverBytes: z.number().int().nonnegative(),
    databaseBytes: z.number().int().nonnegative(),
    backupBytes: z.number().int().nonnegative(),
    /** The data directory's file system; null where it cannot be read. */
    diskFreeBytes: z.number().int().nonnegative().nullable(),
    diskTotalBytes: z.number().int().nonnegative().nullable(),
  }),
  mediaRetentionDays: MediaRetentionDays,
  /** Kept audio older than each choice: what shortening retention to it would delete. */
  audioOlderThan: z.array(
    z.object({
      days: z.union([z.literal(30), z.literal(90), z.literal(180)]),
      files: z.number().int().nonnegative(),
      bytes: z.number().int().nonnegative(),
    }),
  ),
  /** Every account's footprint, largest audio first. */
  users: z.array(
    StorageUse.extend({ id: Id, name: z.string(), email: z.email(), disabled: z.boolean() }),
  ),
  backups: z.object({
    /** Daily database copies on the server itself; null before the first. */
    local: z
      .object({
        lastAt: IsoDateTime,
        count: z.number().int().nonnegative(),
      })
      .nullable(),
    offsite: OffsiteBackup,
  }),
});
export type SystemStatus = z.infer<typeof SystemStatus>;

export const Health = z.object({
  ok: z.boolean(),
  version: z.string(),
  worker: z.object({ alive: z.boolean(), lastSeenAt: IsoDateTime.nullable() }),
  /**
   * The worker's start-up check of its own half of a transcription, on a speech clip that ships
   * with the code (nobody's audio, no provider asked, nothing paid): the clip made into the job's
   * audio, its silences found, the audio cut into chunks and each read out for a recognizer.
   * Whether that worked, and when it ran; absent until a worker that runs it has started.
   */
  selfTest: z.object({ ok: z.boolean(), at: IsoDateTime }).optional(),
});
export type Health = z.infer<typeof Health>;
