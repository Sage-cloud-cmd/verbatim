import { z } from "zod";
import { Id, IsoDateTime, Milliseconds } from "./common";

export const Role = z.enum(["admin", "member"]);
export type Role = z.infer<typeof Role>;

export const Me = z.object({ id: Id, email: z.email(), name: z.string(), role: Role });
export type Me = z.infer<typeof Me>;

// ---------------------------------------------------------------- provider keys (each person pays for their own usage)

/** `asr_backup` runs only when `asr_primary` fails. Notes need `llm`; without it notes stay `unconfigured`. */
export const ProviderSlot = z.enum(["asr_primary", "asr_backup", "llm"]);
export type ProviderSlot = z.infer<typeof ProviderSlot>;

/** `dashscope` = 阿里云百炼, `siliconflow` = 硅基流动, `openai_compatible` = any OpenAI-style endpoint. */
export const ProviderKind = z.enum(["dashscope", "siliconflow", "openai_compatible"]);
export type ProviderKind = z.infer<typeof ProviderKind>;

export const ModelId = z.string().regex(/^[\x20-\x7e]{1,100}$/);

export const ProviderDraft = z.object({
  provider: ProviderKind,
  /** Required for `openai_compatible`; ignored for the named providers. */
  baseUrl: z.url().nullable(),
  model: ModelId,
  /** Omit to keep the stored key. A stored key is reused only while provider and baseUrl are unchanged. */
  apiKey: z.string().min(1).max(500).optional(),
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
  keyHint: z.string().nullable(),
  updatedAt: IsoDateTime,
});
export type ProviderSetting = z.infer<typeof ProviderSetting>;

/**
 * What a person without keys of their own gets from the site (see `Sponsorship`): the slots that
 * run on the site's keys for them, and this month's transcription allowance. Null when the site
 * lends nothing, or when this person is the one lending.
 */
export const SponsoredUse = z.object({
  /** Slots this person has not filled that the site's keys cover. */
  slots: z.array(ProviderSlot),
  monthlyMinutes: z.number().int().positive(),
  usedMinutes: z.number().nonnegative(),
});
export type SponsoredUse = z.infer<typeof SponsoredUse>;

export const ProviderSettings = z.object({
  slots: z.array(ProviderSetting),
  sponsored: SponsoredUse.nullable(),
});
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
  z.object({ ok: z.literal(true), modelMissing: z.boolean(), baseUrl: CorrectedBaseUrl }),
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

// ---------------------------------------------------------------- invites

/**
 * An invitation: whoever opens `<origin>/join#<code>` may create one ordinary account for
 * themselves, until the invitation runs out of uses, expires or is revoked. An admin makes one and
 * sends the link (one link can serve a whole group of friends). Like an upload link, the code
 * stays in the fragment and travels in a header (`INVITE_HEADER`, access `invite`), never in a
 * path or query. The server keeps its hash for lookup and a sealed copy so the admin page can
 * show the link again.
 */
export const INVITE_HEADER = "x-verbatim-invite";
/** 32 random bytes, base64url. */
export const InviteCode = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const InviteState = z.enum(["open", "used_up", "expired", "revoked"]);
export type InviteState = z.infer<typeof InviteState>;

/** What the join page may know before anyone signs up. */
export const InviteInfo = z.object({
  state: InviteState,
  /** Who is inviting, by display name only. */
  inviterName: z.string(),
  expiresAt: IsoDateTime,
  /** Whether a new account continues into DeepTutor (see `DeepTutorStatus`). */
  deeptutor: z.boolean(),
});
export type InviteInfo = z.infer<typeof InviteInfo>;

export const Password = z.string().min(10).max(200);

export const AcceptInviteRequest = z.object({
  name: z.string().trim().min(1).max(50),
  email: z.email(),
  password: Password,
});
export type AcceptInviteRequest = z.infer<typeof AcceptInviteRequest>;

/** The account now exists and this browser is signed in to it (the response sets the session). */
export const AcceptInviteResponse = z.object({ me: Me, deeptutor: z.boolean() });
export type AcceptInviteResponse = z.infer<typeof AcceptInviteResponse>;

export const CreateInviteRequest = z.object({
  maxUses: z.number().int().min(1).max(50).default(10),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  /** For the admin's own eyes: who it is for. */
  note: z.string().trim().min(1).max(100).optional(),
});
export type CreateInviteRequest = z.infer<typeof CreateInviteRequest>;

export const AdminInvite = z.object({
  id: Id,
  /** The whole link to send, `<origin>/join#<code>`. */
  url: z.string(),
  note: z.string().nullable(),
  state: InviteState,
  maxUses: z.number().int().positive(),
  uses: z.number().int().nonnegative(),
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  /** Accounts made through it that still exist, oldest first. */
  joined: z.array(z.object({ id: Id, name: z.string(), email: z.email() })),
});
export type AdminInvite = z.infer<typeof AdminInvite>;
export const AdminInviteList = z.object({ invites: z.array(AdminInvite) });

// ---------------------------------------------------------------- DeepTutor

/**
 * DeepTutor is where people study; Verbatim feeds it. When the server is connected to one
 * (`enabled`), every Verbatim account gets a DeepTutor account that only Verbatim holds the
 * password of, lent the models an admin may lend, with its own 「MCP 服务 → Verbatim」 pointing at
 * this person's library. People never sign in to DeepTutor themselves: `openDeepTutor` returns a
 * one-time sign-in link (DeepTutor's own session handoff), so one account opens both.
 * `account`: `none` until first opened; `failed` keeps the reason in `problem`.
 */
export const DeepTutorAccountState = z.enum(["none", "ready", "failed"]);
export type DeepTutorAccountState = z.infer<typeof DeepTutorAccountState>;

export const DeepTutorStatus = z.object({
  enabled: z.boolean(),
  /** Where DeepTutor lives, for showing; open it through `openDeepTutor`. Null when not enabled. */
  url: z.string().nullable(),
  account: DeepTutorAccountState,
  problem: z.string().nullable(),
});
export type DeepTutorStatus = z.infer<typeof DeepTutorStatus>;

export const OpenDeepTutorRequest = z.object({
  /** A path inside DeepTutor to land on (what its sign-in page was asked for), e.g. `/chat/abc`. */
  next: z
    .string()
    .max(500)
    .regex(/^\/(?!\/)/)
    .optional(),
});
/** `url` signs this browser in to DeepTutor once; it expires in five minutes. */
export const OpenDeepTutorResponse = z.object({ url: z.string() });
export type OpenDeepTutorResponse = z.infer<typeof OpenDeepTutorResponse>;

/** The admin page's view of the connection. `problem` never carries a password or a token. */
export const AdminDeepTutor = z.object({
  enabled: z.boolean(),
  url: z.string().nullable(),
  /** Whether Verbatim can sign in to DeepTutor as its own admin right now. */
  reachable: z.boolean(),
  problem: z.string().nullable(),
  /** Models an admin may lend. With none, friends can open DeepTutor but not chat. */
  lendableModels: z.number().int().nonnegative(),
  /** Verbatim accounts that have their DeepTutor account ready. */
  accounts: z.number().int().nonnegative(),
});
export type AdminDeepTutor = z.infer<typeof AdminDeepTutor>;

// ---------------------------------------------------------------- admin

export const AdminUser = z.object({
  id: Id,
  email: z.email(),
  name: z.string(),
  role: Role,
  disabled: z.boolean(),
  createdAt: IsoDateTime,
  /** `none` also when the server has no DeepTutor. */
  deeptutor: DeepTutorAccountState,
});
export type AdminUser = z.infer<typeof AdminUser>;

export const AdminUserList = z.object({ users: z.array(AdminUser) });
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
 * Lending the site's keys. With it on, a person who has not filled a provider slot runs that slot
 * on the keys of the admin who switched it on (`sponsor`): they can transcribe and get notes the
 * moment their account exists. Transcription through lent keys is metered: `monthlyMinutes` of
 * audio per person per calendar month (UTC), after which jobs fail with `sponsor_quota_exceeded`
 * until the month turns or the person adds a key of their own. Keys are only ever used on the
 * server; nobody else sees them. Off until an admin turns it on.
 */
export const Sponsorship = z.object({
  /** Null = off. */
  sponsor: z.object({ id: Id, name: z.string() }).nullable(),
  monthlyMinutes: z.number().int().min(10).max(100_000),
  /** Slots the sponsor has filled: what can actually be lent. */
  slots: z.array(ProviderSlot),
  /** This month, per person who used lent keys, most first. */
  usage: z.array(
    z.object({ id: Id, name: z.string(), email: z.email(), minutes: z.number().nonnegative() }),
  ),
});
export type Sponsorship = z.infer<typeof Sponsorship>;

/** Turning it on makes the calling admin the sponsor. */
export const UpdateSponsorshipRequest = z.object({
  enabled: z.boolean(),
  monthlyMinutes: z.number().int().min(10).max(100_000),
});
export type UpdateSponsorshipRequest = z.infer<typeof UpdateSponsorshipRequest>;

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
});
export type Health = z.infer<typeof Health>;
