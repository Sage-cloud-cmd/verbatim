// A contract-checked stand-in for apps/api, for developing the pages before the real server exists.
// Every JSON response is parsed with the route's `response` schema before it is sent; a mismatch
// becomes a 500 so drift from the contract shows up immediately.
import {
  type AdminInvite,
  ApiError,
  type ApiErrorCode,
  apiErrorStatus,
  type ExportFormat,
  INVITE_HEADER,
  type InviteInfo,
  type InviteState,
  type LibrarySort,
  type Limits,
  type MediaCleared,
  type MediaRetentionDays,
  type NotesState,
  type OffsiteBackup,
  type Platform,
  type ProviderDraft,
  type ProviderSlot,
  type ProviderTestFailure,
  type RouteDef,
  type RouteName,
  routes,
  type SearchHit,
  type StorageUse,
  type TokenInfo,
  type TranscriptState,
  UPLOAD_LINK_HEADER,
  UPLOAD_LINK_TTL_HOURS,
  type UploadLinkInfo,
  type VideoDetail,
  type VideoSummary,
} from "@verbatim/contract";
import {
  compareOrder,
  countCategories,
  DEFAULT_SPONSOR_MONTHLY_MINUTES,
  formatTimestamp,
  inCategory,
  meteredSeconds,
  minutesOf,
  noAudioReason,
  type OrderKey,
  orderKey,
  overAllowance,
  quotaExceededDetail,
} from "@verbatim/core";
import type { z } from "zod";
import { serveDownloads } from "./downloads";
import {
  audioBytesFor,
  chatModels,
  coverSvg,
  isoAgo,
  LONG_PROVIDER_MESSAGE,
  linesFor,
  MOCK_THINKING,
  type MockProvider,
  type MockToken,
  type MockUser,
  type MockVideo,
  makeNotesMarkdown,
  makeSegments,
  randomId,
  seedProviders,
  seedTokens,
  seedUsers,
  seedVideos,
  speechModels,
  type TranscriptJob,
} from "./fixtures";
import { mockSystemStatus } from "./system";

class Failure extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const fail = (code: ApiErrorCode, message: string): never => {
  throw new Failure(code, message);
};

type Caller = { user: MockUser | null; tokenOwner: MockUser | null };

type Ctx<N extends RouteName> = {
  params: Routes[N] extends { params: infer P extends z.ZodType } ? z.output<P> : undefined;
  query: Routes[N] extends { query: infer Q extends z.ZodType } ? z.output<Q> : undefined;
  body: Routes[N] extends { body: infer B }
    ? B extends z.ZodType
      ? z.output<B>
      : Request
    : undefined;
  /** The person the request acts for (session user, or extension token owner). */
  me: MockUser;
  req: Request;
  /** Headers to send with the JSON reply, like the server's: the session a new account gets. */
  responseHeaders: Headers;
};
type Routes = typeof routes;

type Result<N extends RouteName> = Routes[N]["response"] extends z.ZodType
  ? z.input<Routes[N]["response"]>
  : Response | undefined;

type Handler<N extends RouteName> = (ctx: Ctx<N>) => Result<N> | Promise<Result<N>>;
type Handlers = { [N in RouteName]: Handler<N> };

export type MockOptions = {
  latencyMs?: number;
  maxUploadBytes?: number;
  log?: boolean;
  /** The off-site backup state the admin page shows. */
  offsite?: OffsiteBackup["health"];
  /**
   * How long audio stays when the mock starts. The server's default is 30 days; the mock starts at
   * 180, as if an admin had chosen it, so that shortening has older audio to delete.
   */
  mediaRetentionDays?: MediaRetentionDays;
  /** The extension version /downloads offers (default 0.2.2); null: no release, like a fresh server. */
  extensionLatest?: string | null;
  /**
   * The DeepTutor this server feeds (`DeepTutorStatus` in the contract); `off`, the default here,
   * is a server connected to none, and `true` is `ok`. A new account continues into it, and
   * `/sso/deeptutor` opens it: `ok` at once (a first time takes a moment), `slow` after several
   * seconds, `failing` never (DeepTutor is down, and the admin page says so). `no-models`: people
   * get in, and the admin page warns that there is no model to lend.
   */
  deeptutor?: MockDeepTutor | boolean;
  /**
   * Lent keys (`Sponsorship` in the contract) when the mock starts. `on`: 站长 lends, and 小林
   * (no keys of her own) has used part of this month's allowance. `used-up`: she has used all of
   * it, and has a video that failed for that reason.
   */
  sponsor?: MockSponsor;
};

export const sponsorStates = ["off", "on", "used-up"] as const;
export type MockSponsor = (typeof sponsorStates)[number];

export const deeptutorStates = ["off", "ok", "slow", "failing", "no-models"] as const;
export type MockDeepTutor = (typeof deeptutorStates)[number];
/** Where the mock's DeepTutor "lives", and what it says when it is down. */
const DEEPTUTOR_URL = "https://deeptutor.example.com";
const DEEPTUTOR_DOWN = "连不上 DeepTutor，它可能没有在运行";

const SESSION_COOKIE = "verbatim_mock_session";

/**
 * Development only: the upload links the mock starts with, one per state, opened as `/u#<code>`.
 * The real server makes a random code per link and stores only its hash; these are fixed so the
 * page can be opened without DeepTutor. `POST /api/__mock/upload-link?state=open|used|expired`
 * (mock only, not in the contract) makes another, since an open one is spent by its first upload.
 */
export const MOCK_UPLOAD_LINKS = {
  open: "mock-open-upload-link".padEnd(43, "0"),
  used: "mock-used-upload-link".padEnd(43, "0"),
  expired: "mock-expired-upload-link".padEnd(43, "0"),
} as const;

type MockLink = {
  code: string;
  ownerId: string;
  title: string | null;
  expiresAt: number;
  videoId: string | null;
};

/**
 * Development only: the invitations the mock starts with, one per state, opened as `/join#<code>`.
 * The real server makes a random code per invitation and keeps its hash and a sealed copy; these
 * are fixed so the join page can be opened without making one on the admin page first.
 * `POST /api/__mock/invite?state=open|used_up|expired|revoked` (mock only, not in the contract)
 * makes another.
 */
export const MOCK_INVITES = {
  open: "mock-open-invite".padEnd(43, "0"),
  used_up: "mock-used-up-invite".padEnd(43, "0"),
  expired: "mock-expired-invite".padEnd(43, "0"),
  revoked: "mock-revoked-invite".padEnd(43, "0"),
} as const satisfies Record<InviteState, string>;

type MockInvite = {
  id: string;
  code: string;
  createdBy: string;
  note: string | null;
  maxUses: number;
  uses: number;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  /** The accounts made through it, oldest first. */
  joined: string[];
};
/** Like the server: usable invitations one admin may have at once. */
const MAX_OPEN_INVITES = 50;
const WORKER_SLOTS = 2;
/** Sources the server downloads itself, so their audio can always be fetched again. */
const SERVER_FETCHED = new Set<Platform>(["bilibili", "web"]);
/**
 * The simulated model reads for a tick, thinks over a few more (its thinking grows), writes its
 * notes over a few more, then tidies up.
 */
const READ_TICKS = 1;
const THINK_TICKS = 4;
const WRITE_TICKS = 8;
const MAX_TOKENS_PER_KIND = 5;
const DAY = 86_400_000;

/** A list cursor: the order and the last item's place in it (the server's are opaque too). */
function writeCursor(key: OrderKey, sort: LibrarySort): string {
  return btoa(JSON.stringify({ s: sort, p: key.primary, c: key.created, i: key.id }));
}

function readCursor(cursor: string, sort: LibrarySort): OrderKey | null {
  try {
    const { s, p, c, i } = JSON.parse(atob(cursor)) as Record<string, unknown>;
    if (s !== sort || typeof p !== "number" || typeof c !== "number" || typeof i !== "string")
      return null;
    return { primary: p, created: c, id: i };
  } catch {
    return null;
  }
}

export function createMockApp(options: MockOptions = {}) {
  const latencyMs = options.latencyMs ?? 0;
  const limits: Omit<Limits, "mediaRetentionDays"> = {
    maxUploadBytes: options.maxUploadBytes ?? 4 * 1024 ** 3,
    maxDurationMs: 3 * 3_600_000,
    maxActiveJobsPerUser: 3,
  };
  let mediaRetentionDays: MediaRetentionDays =
    options.mediaRetentionDays === undefined ? 180 : options.mediaRetentionDays;

  const users = seedUsers();
  let videos = seedVideos();
  const providers = seedProviders();
  let tokens = seedTokens();
  const sessions = new Map<string, string>(); // session token -> user id
  const uploads = new Map<
    string,
    {
      ownerId: string;
      filename: string;
      sizeBytes: number;
      contentType: string;
      received: boolean;
      used: boolean;
      /** Made through this upload link, and only usable through it. */
      linkCode: string | null;
    }
  >();
  const LINK_TTL_MS = UPLOAD_LINK_TTL_HOURS * 3_600_000;
  const links: MockLink[] = [
    {
      code: MOCK_UPLOAD_LINKS.open,
      ownerId: "u_member",
      title: "抖音：三分钟讲清楚傅里叶变换",
      expiresAt: Date.now() + LINK_TTL_MS,
      videoId: null,
    },
    {
      code: MOCK_UPLOAD_LINKS.used,
      ownerId: "u_member",
      title: null,
      expiresAt: Date.now() + LINK_TTL_MS / 2,
      videoId: videos.find((v) => v.ownerId === "u_member")?.id ?? null,
    },
    {
      code: MOCK_UPLOAD_LINKS.expired,
      ownerId: "u_member",
      title: "小鹅通课程录屏",
      expiresAt: Date.now() - 3_600_000,
      videoId: null,
    },
  ];
  const invites: MockInvite[] = [
    {
      id: "inv_open",
      code: MOCK_INVITES.open,
      createdBy: "u_admin",
      note: "读书会",
      maxUses: 10,
      uses: 2,
      createdAt: Date.now() - 2 * DAY,
      expiresAt: Date.now() + 5 * DAY,
      revokedAt: null,
      joined: ["u_member", "u_longname"],
    },
    {
      id: "inv_used_up",
      code: MOCK_INVITES.used_up,
      createdBy: "u_admin",
      note: null,
      maxUses: 1,
      uses: 1,
      createdAt: Date.now() - 4 * DAY,
      expiresAt: Date.now() + 3 * DAY,
      revokedAt: null,
      joined: ["u_disabled"],
    },
    {
      id: "inv_expired",
      code: MOCK_INVITES.expired,
      createdBy: "u_admin",
      note: "大学同学",
      maxUses: 10,
      uses: 0,
      createdAt: Date.now() - 8 * DAY,
      expiresAt: Date.now() - DAY,
      revokedAt: null,
      joined: [],
    },
    {
      id: "inv_revoked",
      code: MOCK_INVITES.revoked,
      createdBy: "u_admin",
      note: null,
      maxUses: 5,
      uses: 0,
      createdAt: Date.now() - 3 * DAY,
      expiresAt: Date.now() + 4 * DAY,
      revokedAt: Date.now() - 3 * 3_600_000,
      joined: [],
    },
  ];
  const deeptutor: MockDeepTutor = options.deeptutor === true ? "ok" : options.deeptutor || "off";
  const deeptutorConnected = deeptutor !== "off";
  // Each person's DeepTutor account: none until they open it; 站长 and 小林 have before.
  const deeptutorAccounts = new Map<string, { problem: string | null }>(
    deeptutorConnected
      ? [
          ["u_admin", { problem: null }],
          ["u_member", { problem: deeptutor === "failing" ? DEEPTUTOR_DOWN : null }],
        ]
      : [],
  );
  const deeptutorAccount = (userId: string) => {
    const account = deeptutorAccounts.get(userId);
    return account === undefined
      ? ({ account: "none", problem: null } as const)
      : account.problem === null
        ? ({ account: "ready", problem: null } as const)
        : ({ account: "failed", problem: account.problem } as const);
  };
  /** A wait a person would notice; none in tests, which run the mock without latency. */
  const pause = (ms: number) => (latencyMs > 0 ? Bun.sleep(ms) : undefined);
  /** Like the server: makes the account ready (the first time takes longer), or says why not. */
  async function prepareDeepTutor(user: MockUser): Promise<void> {
    if (!deeptutorConnected) fail("unavailable", "这台服务器没有连接 DeepTutor");
    const first = deeptutorAccount(user.id).account !== "ready";
    await pause(deeptutor === "slow" ? 6000 : first ? 2500 : 300);
    if (deeptutor === "failing") {
      deeptutorAccounts.set(user.id, { problem: DEEPTUTOR_DOWN });
      fail("unavailable", DEEPTUTOR_DOWN);
    }
    deeptutorAccounts.set(user.id, { problem: null });
  }
  const testCalls = new Map<string, number[]>();

  // ------------------------------------------------------------ derived state

  const userById = (id: string) => users.find((u) => u.id === id) ?? null;
  const slotsOf = (userId: string) => providers.get(userId) ?? [];

  // Lent keys, as on the server: a slot a person left empty runs on the sponsor's, and whoever
  // asks "is it configured?" (notes, the worker below, the settings page) gets the same answer.
  let sponsorId: string | null = (options.sponsor ?? "off") === "off" ? null : "u_admin";
  let sponsorMinutes = DEFAULT_SPONSOR_MONTHLY_MINUTES;
  /** Seconds each person has had transcribed on lent keys this month. */
  const lentSeconds = new Map<string, number>(
    sponsorId === null
      ? []
      : [
          ["u_member", options.sponsor === "used-up" ? sponsorMinutes * 60 : 42 * 60],
          ["u_longname", 128.5 * 60],
        ],
  );
  /** The sponsor counts only while still an enabled admin; a deleted one is simply gone. */
  function sponsor(): MockUser | null {
    const lender = sponsorId === null ? null : userById(sponsorId);
    return lender && lender.role === "admin" && !lender.disabled ? lender : null;
  }
  /** The provider a slot runs on for a person: their own, else the sponsor's. */
  function providerFor(
    userId: string,
    slot: ProviderSlot,
  ): (MockProvider & { lent: boolean }) | null {
    const own = slotsOf(userId).find((p) => p.slot === slot);
    if (own) return { ...own, lent: false };
    const lender = sponsor();
    const lent =
      lender && lender.id !== userId ? slotsOf(lender.id).find((p) => p.slot === slot) : undefined;
    return lent ? { ...lent, lent: true } : null;
  }
  const hasLlm = (userId: string) => providerFor(userId, "llm") !== null;
  /** The speech recognition a person's video runs on: the primary, else the backup. */
  const asrFor = (userId: string) =>
    providerFor(userId, "asr_primary") ?? providerFor(userId, "asr_backup");
  if (options.sponsor === "used-up") {
    // What 小林 finds once her month is used up: a video that failed for that reason.
    const durationMs = 18 * 60_000;
    videos.push({
      id: randomId("v"),
      ownerId: "u_member",
      title: "【公开课】机器学习导论：第 4 讲 #机器学习",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1sponsor004",
      sourceKey: "bilibili:BV1sponsor004",
      durationMs,
      createdAt: isoAgo(25 * 60_000),
      language: null,
      transcript: {
        phase: "failed",
        error: "sponsor_quota_exceeded",
        detail: quotaExceededDetail({
          monthlyMinutes: sponsorMinutes,
          usedSeconds: sponsorMinutes * 60,
          inFlightSeconds: 0,
          seconds: durationMs / 1000,
        }),
      },
      failWith: null,
      origin: "asr",
      segments: [],
      transcriptRevision: 0,
      notes: null,
      notesJob: null,
      mediaKeptAt: null,
      audioBytes: 0,
      original: false,
      cover: { label: "机器学习", shade: 2 },
    });
  }

  const queuedTranscripts = () =>
    videos.filter((v) => v.transcript.phase === "queued").sort((a, b) => queuedAt(a) - queuedAt(b));
  const queuedAt = (v: MockVideo) => (v.transcript.phase === "queued" ? v.transcript.queuedAt : 0);

  function transcriptState(v: MockVideo): TranscriptState {
    const t = v.transcript;
    switch (t.phase) {
      case "queued": {
        const position = queuedTranscripts().findIndex((q) => q.id === v.id) + 1;
        return { state: "queued", position: position > 0 ? position : null };
      }
      case "fetching":
        return { state: "fetching" };
      case "transcribing":
        return { state: "transcribing", progress: t.progress };
      case "ready":
        return { state: "ready" };
      case "failed":
        return { state: "failed", error: { code: t.error, detail: t.detail } };
    }
  }

  // As on the server, notes that exist stay readable while the transcript is transcribed again.
  function notesState(v: MockVideo): NotesState {
    const job = v.notesJob;
    if (job?.phase === "queued") return { state: "queued" };
    if (job?.phase === "generating") return { state: "generating", progress: job.progress };
    if (job?.phase === "failed")
      return { state: "failed", error: { code: job.error, detail: job.detail } };
    if (v.notes) return { state: "ready", edited: v.notes.edited, stale: v.notes.stale };
    if (v.transcript.phase !== "ready") return { state: "waiting" };
    if (!hasLlm(v.ownerId)) return { state: "unconfigured" };
    // As on the server: transcribed before there was an LLM to write notes with, so nothing was
    // queued. 「生成笔记」 queues it.
    return { state: "none" };
  }

  function summary(v: MockVideo): VideoSummary {
    return {
      id: v.id,
      title: v.title,
      platform: v.platform,
      sourceUrl: v.sourceUrl,
      durationMs: v.durationMs,
      createdAt: v.createdAt,
      transcript: transcriptState(v),
      notes: notesState(v),
      coverUrl: coverUrl(v),
    };
  }

  /** Like the server: its own address for the kept copy, changing when the picture does. */
  const coverUrl = (v: MockVideo) => (v.cover ? `/api/videos/${v.id}/cover?v=1` : null);

  /** Like the server: audio kept plus the retention in force now; null keeps it for good. */
  const mediaExpiry = (v: MockVideo): number | null =>
    v.mediaKeptAt === null || mediaRetentionDays === null
      ? null
      : new Date(v.mediaKeptAt).getTime() + mediaRetentionDays * DAY;
  const mediaAvailable = (v: MockVideo) =>
    v.mediaKeptAt !== null && (mediaExpiry(v) ?? Number.POSITIVE_INFINITY) > Date.now();

  /** The server's hourly cleanup, at once: audio past the retention goes. */
  function sweepExpired() {
    for (const v of videos) if (v.mediaKeptAt !== null && !mediaAvailable(v)) v.mediaKeptAt = null;
  }
  sweepExpired();

  const transcribing = (v: MockVideo) =>
    v.transcript.phase === "queued" ||
    v.transcript.phase === "fetching" ||
    v.transcript.phase === "transcribing";

  /** Like the server: deletes kept audio and waiting originals, leaving videos being transcribed. */
  function clearAudio(list: readonly MockVideo[]): MediaCleared {
    const cleared = { files: 0, bytes: 0, skipped: 0 };
    for (const v of list) {
      if (transcribing(v)) {
        cleared.skipped += 1;
        continue;
      }
      for (const had of [v.mediaKeptAt !== null, v.original]) {
        if (!had) continue;
        cleared.files += 1;
        cleared.bytes += v.audioBytes;
      }
      v.mediaKeptAt = null;
      v.original = false;
    }
    return cleared;
  }

  function storageOf(userId: string): StorageUse {
    const use = { videos: 0, audioFiles: 0, audioBytes: 0 };
    for (const v of videos) {
      if (v.ownerId !== userId) continue;
      use.videos += 1;
      const files = (v.mediaKeptAt !== null ? 1 : 0) + (v.original ? 1 : 0);
      use.audioFiles += files;
      use.audioBytes += files * v.audioBytes;
    }
    return use;
  }

  function systemStatus() {
    const people = users
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        disabled: u.disabled,
        ...storageOf(u.id),
      }))
      .sort((a, b) => b.audioBytes - a.audioBytes);
    const olderThan = ([30, 90, 180] as const).map((days) => {
      const old = videos.filter(
        (v) =>
          v.mediaKeptAt !== null && new Date(v.mediaKeptAt).getTime() <= Date.now() - days * DAY,
      );
      return { days, files: old.length, bytes: old.reduce((sum, v) => sum + v.audioBytes, 0) };
    });
    return mockSystemStatus(options.offsite ?? "off", {
      mediaRetentionDays,
      users: people,
      audioOlderThan: olderThan,
    });
  }

  /** Like the server: the server fetches Bilibili and links; the rest need the original or audio. */
  const transcribeAgain = (v: MockVideo) =>
    SERVER_FETCHED.has(v.platform) || v.original || mediaAvailable(v);

  function detail(v: MockVideo): VideoDetail {
    // The previous transcript is still described while it is transcribed again.
    const hasTranscript = v.transcript.phase === "ready" || v.segments.length > 0;
    const media = mediaAvailable(v);
    const expiry = mediaExpiry(v);
    return {
      ...summary(v),
      language: v.language,
      transcriptInfo: hasTranscript
        ? {
            origin: v.origin,
            engine: v.origin === "asr" ? "dashscope/qwen-audio-3.0-asr-flash" : null,
            segmentCount: v.segments.length,
            revision: Math.max(1, v.transcriptRevision),
          }
        : null,
      media: {
        available: media,
        expiresAt: media && expiry !== null ? new Date(expiry).toISOString() : null,
      },
      transcribeAgain: transcribeAgain(v),
      notesDraft: v.notesJob?.phase === "generating" ? (v.notesJob.draft ?? null) : null,
      notesThinking: v.notesJob?.phase === "generating" ? (v.notesJob.thinking ?? null) : null,
    };
  }

  const ownVideo = (me: MockUser, id: string): MockVideo =>
    videos.find((v) => v.id === id && v.ownerId === me.id) ?? fail("not_found", "没有这个视频");

  const activeJobs = (userId: string) =>
    videos.filter(
      (v) =>
        v.ownerId === userId &&
        (v.transcript.phase === "queued" ||
          v.transcript.phase === "fetching" ||
          v.transcript.phase === "transcribing"),
    ).length;

  function requireCapacity(userId: string) {
    if (activeJobs(userId) >= limits.maxActiveJobsPerUser)
      fail("limit_reached", `同时最多 ${limits.maxActiveJobsPerUser} 个转录任务`);
  }

  function enqueueTranscript(v: MockVideo) {
    v.transcript = { phase: "queued", queuedAt: Date.now() };
  }

  // ------------------------------------------------------------ simulated worker

  /** Advances every job by one step, like a worker with two slots would over a second or two. */
  function tick() {
    const running = videos.filter(
      (v) =>
        v.transcript.phase === "fetching" ||
        v.transcript.phase === "transcribing" ||
        v.notesJob?.phase === "generating",
    );
    for (const v of running) {
      const t = v.transcript;
      if (t.phase === "fetching") {
        if (v.failWith) {
          v.transcript = { phase: "failed", error: v.failWith, detail: null };
          continue;
        }
        v.durationMs ??= 6 * 60_000 + Math.floor(Math.random() * 6 * 60_000);
        const refused = t.ticks >= 1 ? lentRefusal(v) : null;
        if (refused) {
          v.transcript = refused;
          continue;
        }
        v.transcript = t.ticks >= 1 ? { phase: "transcribing", progress: 0 } : { ...t, ticks: 1 };
      } else if (t.phase === "transcribing") {
        const progress = Math.min(100, t.progress + 20);
        if (progress < 100) {
          v.transcript = { phase: "transcribing", progress };
        } else {
          finishTranscript(v);
        }
      } else if (v.notesJob?.phase === "generating") {
        // Progress bands as the real notes writer reports them: 0–4 while thinking, 5–90 while
        // writing (the draft grows), above 90 while tidying.
        const job = v.notesJob;
        const ticks = (job.ticks ?? 0) + 1;
        const thought = ticks - READ_TICKS;
        const written = thought - THINK_TICKS;
        if (thought <= 0) {
          v.notesJob = { ...job, ticks };
        } else if (thought <= THINK_TICKS) {
          const share = thought / THINK_TICKS;
          v.notesJob = {
            ...job,
            ticks,
            progress: Math.max(job.progress, Math.floor(4 * share)),
            thinking: MOCK_THINKING.slice(0, Math.ceil(MOCK_THINKING.length * share)),
          };
        } else if (written <= WRITE_TICKS) {
          const share = written / WRITE_TICKS;
          const final = makeNotesMarkdown(v.title, v.segments);
          v.notesJob = {
            ...job,
            ticks,
            progress: Math.max(job.progress, Math.floor(5 + 84 * share)),
            draft: final.slice(0, Math.ceil(final.length * share)),
          };
        } else if (written === WRITE_TICKS + 1) {
          v.notesJob = { ...job, ticks, progress: 95 };
        } else {
          const model = providerFor(v.ownerId, "llm")?.model ?? null;
          const markdown = makeNotesMarkdown(v.title, v.segments);
          v.notes = {
            markdown,
            revision: (v.notes?.revision ?? 0) + 1,
            edited: false,
            model,
            stale: false,
            updatedAt: new Date().toISOString(),
          };
          v.notesJob = null;
        }
      }
    }
    let free = WORKER_SLOTS - running.length;
    const waiting = [
      ...queuedTranscripts().map((v) => ({ v, at: queuedAt(v), kind: "transcript" as const })),
      ...videos
        .filter((v) => v.notesJob?.phase === "queued")
        .map((v) => ({
          v,
          at: v.notesJob?.phase === "queued" ? v.notesJob.queuedAt : 0,
          kind: "notes" as const,
        })),
    ].sort((a, b) => a.at - b.at);
    for (const job of waiting) {
      if (free <= 0) break;
      if (job.kind === "transcript") job.v.transcript = { phase: "fetching", ticks: 0 };
      else job.v.notesJob = { phase: "generating", progress: 0 };
      free -= 1;
    }
  }

  /**
   * Like the worker while keys are lent: a person without speech recognition of their own is
   * transcribed on the sponsor's, within the month's allowance. (With lending off the mock
   * transcribes for anyone, keys or not, as it always has.)
   */
  function lentRefusal(v: MockVideo): Extract<TranscriptJob, { phase: "failed" }> | null {
    const lender = sponsor();
    if (!lender || lender.id === v.ownerId || v.origin !== "asr") return null;
    const asr = asrFor(v.ownerId);
    if (!asr) {
      return {
        phase: "failed",
        error: "asr_not_configured",
        detail: "请先在设置里配置语音识别服务",
      };
    }
    const usedSeconds = lentSeconds.get(v.ownerId) ?? 0;
    const seconds = meteredSeconds(v.durationMs ?? 0);
    if (!asr.lent || !overAllowance(sponsorMinutes, usedSeconds, seconds)) return null;
    return {
      phase: "failed",
      error: "sponsor_quota_exceeded",
      detail: quotaExceededDetail({
        monthlyMinutes: sponsorMinutes,
        usedSeconds,
        inFlightSeconds: 0,
        seconds,
      }),
    };
  }

  function finishTranscript(v: MockVideo) {
    const duration = v.durationMs ?? 6 * 60_000;
    v.language ??= v.platform === "youtube" ? "en" : "zh";
    v.segments = makeSegments(duration, v.script ?? linesFor(v.platform, v.language));
    v.transcript = { phase: "ready" };
    v.transcriptRevision += 1;
    // Recognised on a lent key: its length counts against the owner's month.
    if (v.origin === "asr" && asrFor(v.ownerId)?.lent) {
      const used = lentSeconds.get(v.ownerId) ?? 0;
      lentSeconds.set(v.ownerId, used + meteredSeconds(duration));
    }
    // Transcribed: the original goes, the audio is kept (counted from now).
    v.original = false;
    if (v.platform !== "youtube") {
      v.mediaKeptAt = new Date().toISOString();
      v.audioBytes = audioBytesFor(duration);
    }
    if (v.notes?.edited) {
      v.notes.stale = true;
    } else if (hasLlm(v.ownerId)) {
      v.notesJob = { phase: "queued", queuedAt: Date.now() };
    }
  }

  // ------------------------------------------------------------ sources

  function recognize(raw: string): { platform: Platform; key: string; title: string } {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return fail("validation_failed", "链接格式不对");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      fail("unsupported_source", "只支持 http(s) 链接");
    const host = url.hostname.toLowerCase();
    const is = (domain: string) => host === domain || host.endsWith(`.${domain}`);
    if (is("douyin.com") || is("iesdouyin.com"))
      fail("unsupported_source", "抖音视频需要在视频页面用浏览器扩展导入");
    if (is("xiaoeknow.com") || is("xiaoe-tech.com"))
      fail("unsupported_source", "小鹅通课程需要在课程页面用浏览器扩展导入");
    if (is("youtube.com") || is("youtu.be"))
      fail("unsupported_source", "YouTube 视频需要在视频页面用浏览器扩展导入字幕");
    if (is("bilibili.com") || is("b23.tv")) {
      const bvid =
        /\/video\/(BV[0-9A-Za-z]+)/.exec(url.pathname)?.[1] ?? `BV1${url.pathname.slice(1, 10)}`;
      return { platform: "bilibili", key: `bilibili:${bvid}`, title: `B 站视频 ${bvid}` };
    }
    const name = decodeURIComponent(url.pathname.split("/").pop() ?? "") || url.hostname;
    return { platform: "web", key: `web:${url.href}`, title: name };
  }

  function createFromSource(me: MockUser, sourceUrl: string, title?: string) {
    const source = recognize(sourceUrl);
    const existing = videos.find((v) => v.ownerId === me.id && v.sourceKey === source.key);
    if (existing) {
      if (existing.transcript.phase === "failed") {
        requireCapacity(me.id);
        enqueueTranscript(existing);
      }
      return { video: summary(existing), reused: true };
    }
    requireCapacity(me.id);
    const lower = sourceUrl.toLowerCase();
    const v: MockVideo = {
      id: randomId("v"),
      ownerId: me.id,
      title: title ?? source.title,
      platform: source.platform,
      sourceUrl: source.platform === "bilibili" ? sourceUrl : sourceUrl,
      sourceKey: source.key,
      durationMs: null,
      createdAt: new Date().toISOString(),
      language: null,
      transcript: { phase: "queued", queuedAt: Date.now() },
      failWith: lower.includes("fail")
        ? "download_failed"
        : lower.includes("toolong")
          ? "media_too_long"
          : null,
      origin: "asr",
      segments: [],
      transcriptRevision: 0,
      notes: null,
      notesJob: null,
      mediaKeptAt: null,
      audioBytes: 0,
      original: false,
      // The server keeps Bilibili's cover when it reads the video; a stand-in picture here.
      cover: source.platform === "bilibili" ? { label: "B 站视频", shade: videos.length } : null,
    };
    videos.unshift(v);
    return { video: summary(v), reused: false };
  }

  // ------------------------------------------------------------ exports

  function renderExport(v: MockVideo, format: ExportFormat): string {
    const hms = (ms: number, sep: string) => {
      const total = Math.floor(ms / 1000);
      const pad = (n: number, w = 2) => String(n).padStart(w, "0");
      return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}${sep}${pad(ms % 1000, 3)}`;
    };
    switch (format) {
      case "srt":
        return v.segments
          .map((s, i) => `${i + 1}\n${hms(s.startMs, ",")} --> ${hms(s.endMs, ",")}\n${s.text}\n`)
          .join("\n");
      case "vtt":
        return `WEBVTT\n\n${v.segments.map((s) => `${hms(s.startMs, ".")} --> ${hms(s.endMs, ".")}\n${s.text}\n`).join("\n")}`;
      case "txt":
        return v.segments.map((s) => `[${hms(s.startMs, "").slice(0, 8)}] ${s.text}`).join("\n");
      case "md":
        return `${v.notes?.markdown ?? `# ${v.title}`}\n\n## 完整转录\n\n${v.segments
          .map((s) => `- [${formatTimestamp(s.startMs)}] ${s.text}`)
          .join("\n")}\n`;
    }
  }

  // ------------------------------------------------------------ media

  const wavCache = new Map<number, Uint8Array<ArrayBuffer>>();
  function silentWav(durationMs: number): Uint8Array<ArrayBuffer> {
    const seconds = Math.min(20 * 60, Math.max(5, Math.ceil(durationMs / 1000)));
    const cached = wavCache.get(seconds);
    if (cached) return cached;
    const rate = 8000;
    const samples = seconds * rate;
    const bytes = new Uint8Array(44 + samples);
    const view = new DataView(bytes.buffer);
    const ascii = (at: number, text: string) => {
      for (let i = 0; i < text.length; i += 1) view.setUint8(at + i, text.charCodeAt(i));
    };
    ascii(0, "RIFF");
    view.setUint32(4, 36 + samples, true);
    ascii(8, "WAVE");
    ascii(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    ascii(36, "data");
    view.setUint32(40, samples, true);
    // A quiet tick every second so it is audible that playback moves.
    for (let i = 0; i < samples; i += 1)
      bytes[44 + i] = i % rate < 200 ? (i % 16 < 8 ? 140 : 116) : 128;
    wavCache.set(seconds, bytes);
    return bytes;
  }

  function mediaResponse(req: Request, v: MockVideo): Response {
    const body = silentWav(v.durationMs ?? 60_000);
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
    const headers = { "Content-Type": "audio/wav", "Accept-Ranges": "bytes" };
    if (!range) return new Response(body, { headers });
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
    if (start > end || start >= body.length)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${body.length}` },
      });
    return new Response(body.slice(start, end + 1), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${body.length}` },
    });
  }

  // ------------------------------------------------------------ providers

  function providerSettings(userId: string) {
    return {
      slots: slotsOf(userId).map((p) => ({
        slot: p.slot,
        provider: p.provider,
        baseUrl: p.baseUrl,
        model: p.model,
        keyHint: p.apiKey.slice(-4),
        updatedAt: p.updatedAt,
      })),
      sponsored: sponsoredUse(userId),
    };
  }

  const SLOT_ORDER: ProviderSlot[] = ["asr_primary", "asr_backup", "llm"];

  /** Like the server: what lent keys give a person; nothing for the sponsor or while off. */
  function sponsoredUse(userId: string) {
    const lender = sponsor();
    if (!lender || lender.id === userId) return null;
    return {
      slots: SLOT_ORDER.filter((slot) => providerFor(userId, slot)?.lent),
      monthlyMinutes: sponsorMinutes,
      usedMinutes: minutesOf(lentSeconds.get(userId) ?? 0),
    };
  }

  /** The admin page's view: who lends, which of their slots, and this month's usage, most first. */
  function sponsorship() {
    const lender = sponsor();
    return {
      sponsor: lender ? { id: lender.id, name: lender.name } : null,
      monthlyMinutes: sponsorMinutes,
      slots: lender
        ? SLOT_ORDER.filter((slot) => slotsOf(lender.id).some((p) => p.slot === slot))
        : [],
      usage: [...lentSeconds]
        .flatMap(([id, seconds]) => {
          const person = userById(id);
          return person && seconds > 0
            ? [{ id, name: person.name, email: person.email, minutes: minutesOf(seconds) }]
            : [];
        })
        .sort((a, b) => b.minutes - a.minutes),
    };
  }

  /** The key a draft would use: its own, or the stored one while provider and baseUrl are unchanged. */
  function keyFor(
    userId: string,
    slot: ProviderSlot,
    draft: Pick<ProviderDraft, "provider" | "baseUrl" | "apiKey">,
  ): string {
    if (draft.provider === "openai_compatible" && !draft.baseUrl)
      fail("validation_failed", "OpenAI 兼容接口需要填写接口地址");
    if (draft.apiKey) return draft.apiKey;
    const stored = slotsOf(userId).find((p) => p.slot === slot);
    const baseUrl = draft.provider === "openai_compatible" ? draft.baseUrl : null;
    if (stored && stored.provider === draft.provider && stored.baseUrl === baseUrl)
      return stored.apiKey;
    return fail("validation_failed", "需要填写 Key");
  }

  /** Addresses containing "timeout"/"unreachable" and keys containing "bad"/"quota" fail on purpose. */
  function providerRefusal(baseUrl: string | null, key: string) {
    const fails = (reason: ProviderTestFailure) => ({ ok: false as const, reason });
    if (baseUrl?.includes("timeout")) return fails("timeout");
    if (baseUrl?.includes("unreachable")) return fails("unreachable");
    if (key.toLowerCase().includes("bad"))
      return { ...fails("auth_failed"), providerMessage: LONG_PROVIDER_MESSAGE };
    if (key.toLowerCase().includes("quota")) return fails("quota_exceeded");
    return null;
  }

  /** A typed address without a path plays a gateway's homepage: the API is found under `/v1`. */
  function apiBase(draft: Pick<ProviderDraft, "provider" | "baseUrl">): { baseUrl?: string } {
    if (draft.provider !== "openai_compatible" || !draft.baseUrl) return {};
    const base = draft.baseUrl.replace(/\/+$/, "");
    return new URL(base).pathname === "/" ? { baseUrl: `${base}/v1` } : {};
  }

  function throttleTests(userId: string) {
    const now = Date.now();
    const recent = (testCalls.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 10) fail("limit_reached", "每分钟最多测试 10 次");
    recent.push(now);
    testCalls.set(userId, recent);
  }

  const tokenInfo = (t: MockToken): TokenInfo => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
    start: t.secret.slice(0, 8),
    createdAt: t.createdAt,
    lastUsedAt: t.lastUsedAt,
  });

  const adminUser = (u: MockUser) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    disabled: u.disabled,
    createdAt: u.createdAt,
    deeptutor: deeptutorAccount(u.id).account,
  });

  const findUser = (id: string) => userById(id) ?? fail("not_found", "没有这个用户");
  const adminCount = () => users.filter((u) => u.role === "admin" && !u.disabled).length;

  // ------------------------------------------------------------ handlers

  // ------------------------------------------------------------ local uploads and upload links

  type UploadRequest = { filename: string; sizeBytes: number; contentType: string };

  function newUpload(me: MockUser, body: UploadRequest, link: MockLink | null) {
    if (body.sizeBytes > limits.maxUploadBytes) fail("payload_too_large", "文件超过上传上限");
    if (!/^(audio|video)\//.test(body.contentType))
      fail("unsupported_source", "只支持音频和视频文件");
    const uploadId = randomId("up");
    uploads.set(uploadId, {
      ownerId: me.id,
      ...body,
      received: false,
      used: false,
      linkCode: link?.code ?? null,
    });
    const path = link ? routes.uploadLinkPutUpload.path : routes.putUpload.path;
    return {
      uploadId,
      putPath: path.replace(":id", uploadId),
      expiresAt: isoAgo(-24 * 3_600_000),
    };
  }

  /** The upload `id` when it is the caller's: their own, or the one made through their link. */
  function ownUpload(me: MockUser, id: string, link: MockLink | null) {
    const upload = uploads.get(id);
    if (!upload || upload.ownerId !== me.id || upload.linkCode !== (link?.code ?? null))
      return fail("not_found", "没有这个上传");
    return upload;
  }

  async function receiveUpload(upload: { sizeBytes: number; received: boolean }, req: Request) {
    let total = 0;
    if (req.body) {
      for await (const chunk of req.body) {
        total += chunk.byteLength;
        if (total > upload.sizeBytes || total > limits.maxUploadBytes)
          fail("payload_too_large", "文件超过声明的大小");
        // Slow enough that the progress bar is visible on localhost.
        await Bun.sleep(2);
      }
    }
    if (total !== upload.sizeBytes) fail("validation_failed", "文件大小和声明的不一致");
    upload.received = true;
  }

  function videoFromUpload(me: MockUser, uploadId: string, title: string | undefined) {
    const upload = uploads.get(uploadId);
    if (!upload || upload.ownerId !== me.id) return fail("not_found", "没有这个上传");
    if (!upload.received) return fail("conflict", "文件还没传完");
    const existing = videos.find(
      (v) => v.ownerId === me.id && v.sourceKey === `upload:${uploadId}`,
    );
    if (existing) return { video: existing, reused: true };
    requireCapacity(me.id);
    upload.used = true;
    const v: MockVideo = {
      id: randomId("v"),
      ownerId: me.id,
      title: title ?? upload.filename.replace(/\.[^.]+$/, ""),
      platform: "upload",
      sourceUrl: null,
      sourceKey: `upload:${uploadId}`,
      durationMs: null,
      createdAt: new Date().toISOString(),
      language: null,
      transcript: { phase: "queued", queuedAt: Date.now() },
      failWith: upload.filename.toLowerCase().includes("fail") ? "asr_failed" : null,
      origin: "asr",
      segments: [],
      transcriptRevision: 0,
      notes: null,
      notesJob: null,
      mediaKeptAt: null,
      audioBytes: upload.sizeBytes,
      original: true,
      cover: null,
    };
    videos.unshift(v);
    return { video: v, reused: false };
  }

  const linkState = (link: MockLink): UploadLinkInfo["state"] =>
    link.videoId ? "used" : link.expiresAt <= Date.now() ? "expired" : "open";

  function linkInfo(link: MockLink): UploadLinkInfo {
    const video = link.videoId ? videos.find((v) => v.id === link.videoId) : undefined;
    return {
      state: linkState(link),
      title: link.title,
      expiresAt: new Date(link.expiresAt).toISOString(),
      maxUploadBytes: limits.maxUploadBytes,
      video: video ? { title: video.title, transcript: transcriptState(video) } : null,
    };
  }

  /** The link whose code the request carries (any state); the info route answers for all of them. */
  const linkOf = (req: Request): MockLink =>
    links.find((l) => l.code === req.headers.get(UPLOAD_LINK_HEADER)) ??
    fail("unauthorized", "上传链接无效");

  function openLinkOf(req: Request): MockLink {
    const link = linkOf(req);
    const state = linkState(link);
    if (state === "used") fail("conflict", "这个上传链接已经用过了");
    if (state === "expired") fail("conflict", "这个上传链接已经过期了");
    return link;
  }

  /** Development only (see `MOCK_UPLOAD_LINKS`): another link in the asked state, for u_member. */
  function mintLink(search: URLSearchParams): Response {
    const state = search.get("state") ?? "open";
    const link: MockLink = {
      code: randomId("mocklink")
        .replace(/[^A-Za-z0-9_-]/g, "")
        .padEnd(43, "0")
        .slice(0, 43),
      ownerId: "u_member",
      title: search.get("title"),
      expiresAt: state === "expired" ? Date.now() - 60_000 : Date.now() + LINK_TTL_MS,
      videoId: state === "used" ? (videos.find((v) => v.ownerId === "u_member")?.id ?? null) : null,
    };
    links.push(link);
    return json({ state: linkState(link), url: `/u#${link.code}` });
  }

  // ------------------------------------------------------------ invitations

  /** Like the server: stopped (or its maker no longer an enabled admin), then expired, then full. */
  function inviteState(invite: MockInvite): InviteState {
    const maker = userById(invite.createdBy);
    if (invite.revokedAt !== null || maker?.role !== "admin" || maker.disabled) return "revoked";
    if (invite.expiresAt <= Date.now()) return "expired";
    return invite.uses >= invite.maxUses ? "used_up" : "open";
  }

  /** The invitation whose code the request carries, in any state; gone with whoever made it. */
  const inviteOf = (req: Request): MockInvite =>
    invites.find(
      (i) => i.code === req.headers.get(INVITE_HEADER) && userById(i.createdBy) !== null,
    ) ?? fail("unauthorized", "邀请链接无效");

  const inviteInfo = (invite: MockInvite): InviteInfo => ({
    state: inviteState(invite),
    inviterName: userById(invite.createdBy)?.name ?? "",
    expiresAt: new Date(invite.expiresAt).toISOString(),
    deeptutor: deeptutorConnected,
  });

  const adminInvite = (invite: MockInvite, req: Request): AdminInvite => ({
    id: invite.id,
    url: `${new URL(req.url).origin}/join#${invite.code}`,
    note: invite.note,
    state: inviteState(invite),
    maxUses: invite.maxUses,
    uses: invite.uses,
    createdAt: new Date(invite.createdAt).toISOString(),
    expiresAt: new Date(invite.expiresAt).toISOString(),
    joined: invite.joined.flatMap((id) => {
      const user = userById(id);
      return user ? [{ id: user.id, name: user.name, email: user.email }] : [];
    }),
  });

  function newInvite(
    createdBy: string,
    request: { maxUses: number; expiresInDays: number; note?: string | undefined },
  ): MockInvite {
    const invite: MockInvite = {
      id: randomId("inv"),
      code: `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "").slice(0, 43),
      createdBy,
      note: request.note ?? null,
      maxUses: request.maxUses,
      uses: 0,
      createdAt: Date.now(),
      expiresAt: Date.now() + request.expiresInDays * DAY,
      revokedAt: null,
      joined: [],
    };
    invites.push(invite);
    return invite;
  }

  /** Development only (see `MOCK_INVITES`): another invitation of the admin's, in the asked state. */
  function mintInvite(search: URLSearchParams): Response {
    const state = search.get("state") ?? "open";
    const invite = newInvite("u_admin", {
      maxUses: state === "used_up" ? 1 : 10,
      expiresInDays: 7,
    });
    if (state === "used_up") invite.uses = 1;
    if (state === "expired") invite.expiresAt = Date.now() - 60_000;
    if (state === "revoked") invite.revokedAt = Date.now();
    return json({ state: inviteState(invite), url: `/join#${invite.code}` });
  }

  /** Development only: where the mock's sign-in link leads, in place of DeepTutor itself. */
  function deeptutorPage(search: URLSearchParams): Response {
    const html = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const next = search.get("next");
    return new Response(
      `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>DeepTutor（mock）</title>
<body style="margin:0;min-height:100dvh;display:grid;place-items:center;font:16px/1.7 system-ui,sans-serif">
<main style="padding:24px;text-align:center">
<h1 style="font-size:22px">这里会是 DeepTutor</h1>
<p>真实的服务器会带着登录状态把你送进 DeepTutor。</p>
<p>账号：${html(search.get("as") ?? "")}${next ? `<br>要去的页面：${html(next)}` : ""}</p>
<p><a href="/">回到 Verbatim</a></p>
</main></body></html>`,
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }

  const handlers: Handlers = {
    health: () => ({
      ok: true,
      version: "mock",
      worker: { alive: true, lastSeenAt: new Date().toISOString() },
    }),
    limits: () => ({ ...limits, mediaRetentionDays }),
    me: ({ me }) => ({ id: me.id, email: me.email, name: me.name, role: me.role }),
    myStorage: ({ me }) => ({ ...storageOf(me.id), mediaRetentionDays }),
    clearMyMedia: ({ me }) => clearAudio(videos.filter((v) => v.ownerId === me.id)),

    // Like the server: filter and order in memory, continue after the cursor's place.
    listVideos: ({ me, query }) => {
      const { sort } = query;
      const after = query.cursor === undefined ? null : readCursor(query.cursor, sort);
      if (query.cursor !== undefined && !after) fail("validation_failed", "cursor 无效");
      const listed = videos
        .filter((v) => v.ownerId === me.id)
        .map(summary)
        .filter((v) => inCategory(v, query.category))
        .map((video) => ({ video, key: orderKey(video, sort) }))
        .sort((a, b) => compareOrder(a.key, b.key, sort));
      const rest = after ? listed.filter(({ key }) => compareOrder(key, after, sort) > 0) : listed;
      const page = rest.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(({ video }) => video),
        nextCursor: rest.length > query.limit && last ? writeCursor(last.key, sort) : null,
        total: listed.length,
      };
    },
    libraryCategories: ({ me }) =>
      countCategories(videos.filter((v) => v.ownerId === me.id).map(summary)),
    createVideo: ({ me, body }) => {
      if (body.kind === "url") return createFromSource(me, body.url);
      // An upload made through a link belongs to that link, not to the library's composer.
      ownUpload(me, body.uploadId, null);
      const { video, reused } = videoFromUpload(me, body.uploadId, body.title);
      return { video: summary(video), reused };
    },
    getVideo: ({ me, params }) => detail(ownVideo(me, params.id)),
    patchVideo: ({ me, params, body }) => {
      const v = ownVideo(me, params.id);
      v.title = body.title;
      return summary(v);
    },
    deleteVideo: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      videos = videos.filter((x) => x !== v);
      return undefined;
    },
    retryVideo: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      if (v.transcript.phase !== "failed" && v.transcript.phase !== "ready") {
        fail("conflict", "转录还在进行，完成后才能重新转录");
      }
      // Like the server: Bilibili and web links are fetched again; uploads and what the
      // extension imported only while the original or the kept audio is there.
      if (!transcribeAgain(v)) fail("conflict", noAudioReason(v.platform));
      requireCapacity(me.id);
      v.failWith = null;
      enqueueTranscript(v);
      return summary(v);
    },
    getTranscript: ({ me, params, query }) => {
      const v = ownVideo(me, params.id);
      const inRange = v.segments.filter(
        (s) =>
          (query.fromMs === undefined || s.endMs > query.fromMs) &&
          (query.toMs === undefined || s.startMs < query.toMs),
      );
      const start = query.cursor ? Number(query.cursor) : 0;
      const segments = inRange.slice(start, start + query.limit);
      const next = start + query.limit < inRange.length ? String(start + query.limit) : null;
      return { segments, totalSegments: v.segments.length, nextCursor: next };
    },
    exportVideo: ({ me, params, query }) => {
      const v = ownVideo(me, params.id);
      if (v.transcript.phase !== "ready") fail("conflict", "转录还没完成");
      const name = `${v.title}.${query.format}`;
      return new Response(renderExport(v, query.format), {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="export.${query.format}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        },
      });
    },
    getMedia: ({ me, params, req }) => {
      const v = detail(ownVideo(me, params.id));
      if (!v.media.available) fail("not_found", "音频已过期");
      return mediaResponse(req, ownVideo(me, params.id));
    },
    deleteVideoMedia: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      if (transcribing(v)) fail("conflict", "这个视频正在转录，转录完成后才能删除音频");
      return clearAudio([v]);
    },
    // The server sends its JPEG copy; the mock draws an SVG stand-in. `missing` has none.
    getCover: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      if (!v.cover || v.cover === "missing") return fail("not_found", "没有封面");
      return new Response(coverSvg(v.cover), {
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=86400" },
      });
    },
    getNotes: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      return v.notes ?? fail("not_found", "还没有笔记");
    },
    updateNotes: ({ me, params, body }) => {
      const v = ownVideo(me, params.id);
      if (!v.notes) return fail("not_found", "还没有笔记");
      if (v.notes.revision !== body.baseRevision) return fail("conflict", "笔记已有新版本");
      v.notes = {
        ...v.notes,
        markdown: body.markdown,
        revision: v.notes.revision + 1,
        edited: true,
        updatedAt: new Date().toISOString(),
      };
      return v.notes;
    },
    regenerateNotes: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      if (v.transcript.phase !== "ready") fail("conflict", "转录还没完成");
      if (!hasLlm(me.id)) fail("validation_failed", "还没有配置 LLM");
      if (v.notesJob?.phase === "queued" || v.notesJob?.phase === "generating")
        fail("conflict", "笔记正在生成");
      v.notesJob = { phase: "queued", queuedAt: Date.now() };
      return summary(v);
    },
    search: ({ me, query }) => {
      const q = query.q.toLowerCase();
      const hits: SearchHit[] = [];
      for (const v of videos.filter((x) => x.ownerId === me.id)) {
        if (v.title.toLowerCase().includes(q))
          hits.push({
            videoId: v.id,
            title: v.title,
            platform: v.platform,
            sourceUrl: v.sourceUrl,
            coverUrl: coverUrl(v),
            match: "title",
            startMs: null,
            snippet: v.title,
          });
        for (const s of v.segments) {
          const at = s.text.toLowerCase().indexOf(q);
          if (at < 0) continue;
          const from = Math.max(0, at - 20);
          const snippet = `${from > 0 ? "…" : ""}${s.text.slice(from, at + q.length + 30)}`;
          hits.push({
            videoId: v.id,
            title: v.title,
            platform: v.platform,
            sourceUrl: v.sourceUrl,
            coverUrl: coverUrl(v),
            match: "transcript",
            startMs: s.startMs,
            snippet,
          });
          if (hits.length >= query.limit) break;
        }
        if (hits.length >= query.limit) break;
      }
      return { hits: hits.slice(0, query.limit) };
    },

    createUpload: ({ me, body }) => newUpload(me, body, null),
    putUpload: async ({ me, params, body: req }) => {
      await receiveUpload(ownUpload(me, params.id, null), req);
      return undefined;
    },

    uploadLinkInfo: ({ req }) => linkInfo(linkOf(req)),
    uploadLinkCreateUpload: ({ me, body, req }) => newUpload(me, body, openLinkOf(req)),
    uploadLinkPutUpload: async ({ me, params, body, req }) => {
      await receiveUpload(ownUpload(me, params.id, openLinkOf(req)), body);
      return undefined;
    },
    uploadLinkCreateVideo: ({ me, body, req }) => {
      const link = openLinkOf(req);
      ownUpload(me, body.uploadId, link);
      const { video } = videoFromUpload(me, body.uploadId, body.title ?? link.title ?? undefined);
      link.videoId = video.id;
      return linkInfo(link);
    },

    createImport: ({ me, body }) => {
      if (body.kind === "link") return createFromSource(me, body.pageUrl);
      const existing = videos.find((v) => v.ownerId === me.id && v.sourceUrl === body.pageUrl);
      if (existing) return { video: summary(existing), reused: true };
      requireCapacity(me.id);
      const v: MockVideo = {
        id: randomId("v"),
        ownerId: me.id,
        title: body.title,
        platform: body.kind === "subtitles" ? "youtube" : "douyin",
        sourceUrl: body.pageUrl,
        sourceKey: body.pageUrl,
        durationMs: body.durationMs ?? null,
        createdAt: new Date().toISOString(),
        language: body.kind === "subtitles" ? body.language : null,
        transcript: { phase: "queued", queuedAt: Date.now() },
        failWith: null,
        origin: body.kind === "subtitles" ? "platform_subtitles" : "asr",
        segments: [],
        transcriptRevision: 0,
        notes: null,
        notesJob: null,
        mediaKeptAt: null,
        audioBytes: body.kind === "media" ? audioBytesFor(body.durationMs ?? 5 * 60_000) : 0,
        original: body.kind === "media",
        cover: null,
      };
      videos.unshift(v);
      return { video: summary(v), reused: false };
    },
    lookupImport: ({ me, query }) => {
      const v = videos.find((x) => x.ownerId === me.id && x.sourceUrl === query.pageUrl);
      return { video: v ? summary(v) : null };
    },

    getProviders: ({ me }) => providerSettings(me.id),
    putProvider: ({ me, params, body }) => {
      const apiKey = keyFor(me.id, params.slot, body);
      const next: MockProvider = {
        slot: params.slot,
        provider: body.provider,
        baseUrl: body.provider === "openai_compatible" ? body.baseUrl : null,
        model: body.model,
        apiKey,
        updatedAt: new Date().toISOString(),
      };
      providers.set(me.id, [...slotsOf(me.id).filter((p) => p.slot !== params.slot), next]);
      return providerSettings(me.id);
    },
    deleteProvider: ({ me, params }) => {
      providers.set(
        me.id,
        slotsOf(me.id).filter((p) => p.slot !== params.slot),
      );
      return providerSettings(me.id);
    },
    testProvider: async ({ me, params, body }) => {
      throttleTests(me.id);
      const key = keyFor(me.id, params.slot, body);
      await Bun.sleep(900);
      const refused = providerRefusal(body.baseUrl, key);
      if (refused) return refused;
      const known = params.slot === "llm" ? chatModels : speechModels;
      return { ok: true, modelMissing: !known.includes(body.model), ...apiBase(body) };
    },
    listProviderModels: async ({ me, params, body }) => {
      throttleTests(me.id);
      const key = keyFor(me.id, params.slot, body);
      await Bun.sleep(600);
      const refused = providerRefusal(body.baseUrl, key);
      if (refused) return refused;
      const models = params.slot === "llm" ? chatModels : speechModels;
      return { ok: true, models, filtered: true, ...apiBase(body) };
    },

    listTokens: ({ me }) => ({
      tokens: tokens.filter((t) => t.ownerId === me.id).map(tokenInfo),
    }),
    createToken: ({ me, body }) => {
      const same = tokens.filter((t) => t.ownerId === me.id && t.kind === body.kind);
      if (same.length >= MAX_TOKENS_PER_KIND) fail("limit_reached", "每类令牌最多 5 个");
      const token: MockToken = {
        id: randomId("t"),
        ownerId: me.id,
        name: body.name,
        kind: body.kind,
        secret: `vbt_${crypto.randomUUID().replaceAll("-", "")}`,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      };
      tokens.push(token);
      return { token: token.secret, info: tokenInfo(token) };
    },
    deleteToken: ({ me, params }) => {
      const token = tokens.find((t) => t.id === params.id && t.ownerId === me.id);
      if (!token) fail("not_found", "没有这个令牌");
      tokens = tokens.filter((t) => t !== token);
      return undefined;
    },

    listUsers: () => ({ users: users.map(adminUser) }),
    createUser: ({ body }) => {
      if (users.some((u) => u.email.toLowerCase() === body.email.toLowerCase()))
        fail("conflict", "这个邮箱已经有账号");
      const user: MockUser = {
        id: randomId("u"),
        email: body.email,
        name: body.name,
        role: "member",
        disabled: false,
        createdAt: new Date().toISOString(),
        password: body.password,
      };
      users.push(user);
      providers.set(user.id, []);
      return adminUser(user);
    },
    updateUser: ({ me, params, body }) => {
      const user = findUser(params.id);
      if (user.id === me.id && body.disabled) fail("conflict", "不能停用自己");
      if (user.role === "admin" && body.role === "member" && adminCount() <= 1)
        fail("conflict", "不能把最后一个管理员降级");
      if (body.role) user.role = body.role;
      if (body.disabled !== undefined) {
        user.disabled = body.disabled;
        if (body.disabled) for (const [s, uid] of sessions) if (uid === user.id) sessions.delete(s);
      }
      return adminUser(user);
    },
    setUserPassword: ({ params, body }) => {
      findUser(params.id).password = body.password;
      return undefined;
    },
    deleteUser: ({ me, params }) => {
      const user = findUser(params.id);
      if (user.id === me.id) fail("conflict", "不能删除自己");
      users.splice(users.indexOf(user), 1);
      videos = videos.filter((v) => v.ownerId !== user.id);
      tokens = tokens.filter((t) => t.ownerId !== user.id);
      return undefined;
    },
    systemStatus,
    updateSiteSettings: ({ body }) => {
      mediaRetentionDays = body.mediaRetentionDays;
      // The server deletes within the hour; the mock at once.
      sweepExpired();
      return systemStatus();
    },
    clearUserMedia: ({ params }) => {
      const user = findUser(params.id);
      return clearAudio(videos.filter((v) => v.ownerId === user.id));
    },
    clearAllMedia: () => clearAudio(videos),

    // Baseline stand-ins so the route table is complete; each lane replaces its own.
    getInvite: ({ req }) => inviteInfo(inviteOf(req)),
    acceptInvite: ({ req, body, responseHeaders }) => {
      const invite = inviteOf(req);
      const state = inviteState(invite);
      if (state === "revoked") fail("forbidden", "这个邀请已经停用了");
      if (state === "expired") fail("forbidden", "这个邀请已经过期了");
      if (state === "used_up") fail("forbidden", "这个邀请的名额已经用完了");
      const email = body.email.toLowerCase();
      if (users.some((u) => u.email.toLowerCase() === email))
        fail("conflict", "这个邮箱已经有账号了，直接登录就行");
      const user: MockUser = {
        id: randomId("u"),
        email,
        name: body.name,
        role: "member",
        disabled: false,
        createdAt: new Date().toISOString(),
        password: body.password,
      };
      users.push(user);
      providers.set(user.id, []);
      invite.uses += 1;
      invite.joined.push(user.id);
      // Like the server: the reply signs the browser in to the new account.
      const token = crypto.randomUUID();
      sessions.set(token, user.id);
      responseHeaders.set(
        "Set-Cookie",
        `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax`,
      );
      return {
        me: { id: user.id, email: user.email, name: user.name, role: user.role },
        deeptutor: deeptutorConnected,
      };
    },
    listInvites: ({ req }) => ({
      invites: invites
        .filter((i) => userById(i.createdBy) !== null)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((i) => adminInvite(i, req)),
    }),
    createInvite: ({ me, body, req }) => {
      const open = invites.filter((i) => i.createdBy === me.id && inviteState(i) === "open");
      if (open.length >= MAX_OPEN_INVITES)
        fail("limit_reached", `最多同时有 ${MAX_OPEN_INVITES} 个还能用的邀请，先停用几个再建`);
      return adminInvite(newInvite(me.id, body), req);
    },
    revokeInvite: ({ params }) => {
      const invite = invites.find((i) => i.id === params.id) ?? fail("not_found", "邀请不存在");
      invite.revokedAt ??= Date.now();
      return undefined;
    },
    deeptutorStatus: ({ me }) => ({
      enabled: deeptutorConnected,
      url: deeptutorConnected ? DEEPTUTOR_URL : null,
      ...deeptutorAccount(me.id),
    }),
    // The real link signs the browser in to DeepTutor; the mock's leads to a page that says so.
    openDeepTutor: async ({ me, body }) => {
      await prepareDeepTutor(me);
      const query = new URLSearchParams({
        as: me.email,
        ...(body.next ? { next: body.next } : {}),
      });
      return { url: `/api/__mock/deeptutor?${query}` };
    },
    adminDeepTutor: () => ({
      enabled: deeptutorConnected,
      url: deeptutorConnected ? DEEPTUTOR_URL : null,
      reachable: deeptutorConnected && deeptutor !== "failing",
      problem: deeptutor === "failing" ? DEEPTUTOR_DOWN : null,
      lendableModels: deeptutor === "ok" || deeptutor === "slow" ? 3 : 0,
      accounts: users.filter((u) => deeptutorAccount(u.id).account === "ready").length,
    }),
    repairUserDeepTutor: async ({ params }) => {
      const user = findUser(params.id);
      await prepareDeepTutor(user);
      return adminUser(user);
    },
    getSponsorship: sponsorship,
    updateSponsorship: ({ me, body }) => {
      if (body.enabled && !slotsOf(me.id).some((p) => p.slot === "asr_primary"))
        fail(
          "validation_failed",
          "你还没有填语音识别（主）的 Key，没有可以借出的：先在「设置 → 服务商」里填好",
        );
      sponsorId = body.enabled ? me.id : null;
      sponsorMinutes = body.monthlyMinutes;
      return sponsorship();
    },
  };

  // ------------------------------------------------------------ Better Auth stand-in

  const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), {
      ...init,
      headers: { "Content-Type": "application/json", ...init.headers },
    });

  function sessionUser(req: Request): { token: string; user: MockUser } | null {
    const cookie = req.headers.get("cookie") ?? "";
    const token = cookie
      .split(";")
      .map((part) => part.trim().split("="))
      .find(([name]) => name === SESSION_COOKIE)?.[1];
    if (!token) return null;
    const user = userById(sessions.get(token) ?? "");
    return user && !user.disabled ? { token, user } : null;
  }

  const authUser = (u: MockUser) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    image: null,
    emailVerified: true,
    createdAt: u.createdAt,
    updatedAt: u.createdAt,
    role: u.role,
    banned: u.disabled,
  });

  async function handleAuth(req: Request, path: string): Promise<Response> {
    const authError = (status: number, code: string, message: string) =>
      json({ code, message }, { status });
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    switch (path) {
      case "/sign-in/email": {
        const { email, password } = body as { email?: string; password?: string };
        const user = users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
        if (!user || user.password !== password)
          return authError(401, "INVALID_EMAIL_OR_PASSWORD", "Invalid email or password");
        if (user.disabled)
          return authError(403, "BANNED_USER", "You have been banned from this application");
        const token = crypto.randomUUID();
        sessions.set(token, user.id);
        return json(
          { redirect: false, token, user: authUser(user) },
          {
            headers: { "Set-Cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax` },
          },
        );
      }
      case "/get-session": {
        const current = sessionUser(req);
        if (!current) return json(null);
        const now = new Date();
        return json({
          session: {
            id: current.token.slice(0, 8),
            token: current.token,
            userId: current.user.id,
            expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
            ipAddress: null,
            userAgent: null,
          },
          user: authUser(current.user),
        });
      }
      case "/sign-out": {
        const current = sessionUser(req);
        if (current) sessions.delete(current.token);
        return json(
          { success: true },
          {
            headers: {
              "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
            },
          },
        );
      }
      case "/change-password": {
        const current = sessionUser(req);
        if (!current) return authError(401, "UNAUTHORIZED", "Unauthorized");
        const { currentPassword, newPassword, revokeOtherSessions } = body as {
          currentPassword?: string;
          newPassword?: string;
          revokeOtherSessions?: boolean;
        };
        if (!newPassword || newPassword.length < 10)
          return authError(400, "PASSWORD_TOO_SHORT", "Password too short");
        if (current.user.password !== currentPassword)
          return authError(400, "INVALID_PASSWORD", "Invalid password");
        current.user.password = newPassword;
        if (revokeOtherSessions)
          for (const [s, uid] of sessions)
            if (uid === current.user.id && s !== current.token) sessions.delete(s);
        return json({ token: null, user: authUser(current.user) });
      }
      default:
        return authError(404, "NOT_FOUND", "Not found");
    }
  }

  // ------------------------------------------------------------ dispatch

  const table = (Object.entries(routes) as [RouteName, RouteDef][]).map(([name, def]) => {
    const keys: string[] = [];
    const pattern = def.path.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
      keys.push(key);
      return "([^/]+)";
    });
    return { name, def, keys, regex: new RegExp(`^${pattern}$`) };
  });

  function errorResponse(code: ApiErrorCode, message: string): Response {
    return json(ApiError.parse({ error: { code, message } }), { status: apiErrorStatus[code] });
  }

  function authorize(def: RouteDef, req: Request): Caller & { me: MockUser | null } {
    const session = sessionUser(req)?.user ?? null;
    const bearer = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    const token = bearer
      ? tokens.find((t) => t.secret === bearer && t.kind === "extension")
      : undefined;
    if (token) token.lastUsedAt = new Date().toISOString();
    const tokenOwner = token ? userById(token.ownerId) : null;
    switch (def.access) {
      case "public":
        return { user: session, tokenOwner, me: session };
      case "session":
        return { user: session, tokenOwner, me: session ?? fail("unauthorized", "请先登录") };
      case "admin":
        if (!session) fail("unauthorized", "请先登录");
        if (session?.role !== "admin") fail("forbidden", "只有管理员可以操作");
        return { user: session, tokenOwner, me: session };
      case "extension":
        return { user: session, tokenOwner, me: tokenOwner ?? fail("unauthorized", "令牌无效") };
      case "session_or_extension":
        return {
          user: session,
          tokenOwner,
          me: session ?? tokenOwner ?? fail("unauthorized", "请先登录"),
        };
      case "upload_link":
        // The link acts as its owner, whoever (if anyone) is signed in.
        return { user: session, tokenOwner, me: userById(linkOf(req).ownerId) };
      case "invite":
        // The code is the only credential: whoever holds it is nobody yet, signed in or not.
        inviteOf(req);
        return { user: session, tokenOwner, me: session };
    }
  }

  async function handleApi(req: Request, pathname: string, search: URLSearchParams) {
    const candidates = table.filter((r) => r.regex.test(pathname));
    if (candidates.length === 0) return errorResponse("not_found", "没有这个接口");
    const match = candidates.find((r) => r.def.method === req.method);
    if (!match) return errorResponse("not_found", "没有这个接口");
    const { name, def, keys, regex } = match;
    try {
      const { me } = authorize(def, req);
      const groups = regex.exec(pathname)?.slice(1) ?? [];
      const rawParams = Object.fromEntries(
        keys.map((k, i) => [k, decodeURIComponent(groups[i] ?? "")]),
      );
      const params = def.params
        ? def.params.safeParse(rawParams)
        : { success: true, data: undefined };
      const query = def.query
        ? def.query.safeParse(Object.fromEntries(search))
        : { success: true, data: undefined };
      let body: unknown;
      if (def.body === "raw") body = req;
      else if (def.body) {
        const raw = await req.json().catch(() => undefined);
        const parsed = def.body.safeParse(raw);
        if (!parsed.success) return errorResponse("validation_failed", "请求内容不符合要求");
        body = parsed.data;
      }
      if (!params.success || !query.success)
        return errorResponse("validation_failed", "请求参数不符合要求");
      const handler = handlers[name] as unknown as (ctx: unknown) => unknown;
      const responseHeaders = new Headers();
      const result = await handler({
        params: params.data,
        query: query.data,
        body,
        me,
        req,
        responseHeaders,
      });
      if (result instanceof Response) return result;
      if (def.response === "empty") return new Response(null, { status: 204 });
      if (typeof def.response === "string") return errorResponse("internal", "mock 缺少响应");
      const checked = def.response.safeParse(result);
      if (!checked.success) {
        console.error(`[mock] ${name} response does not match the contract`, checked.error.issues);
        return errorResponse("internal", "mock 响应不符合契约");
      }
      return json(checked.data, { headers: Object.fromEntries(responseHeaders) });
    } catch (error) {
      if (error instanceof Failure) return errorResponse(error.code, error.message);
      console.error(`[mock] ${name} failed`, error);
      return errorResponse("internal", "mock 内部错误");
    }
  }

  const downloads = serveDownloads(
    options.extensionLatest === undefined ? "0.2.2" : options.extensionLatest,
  );

  async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (latencyMs > 0 && !url.pathname.endsWith("/media")) await Bun.sleep(latencyMs);
    const response =
      downloads(url.pathname) ??
      (url.pathname.startsWith("/api/auth/")
        ? await handleAuth(req, url.pathname.slice("/api/auth".length))
        : url.pathname === "/api/__mock/upload-link" && req.method === "POST"
          ? mintLink(url.searchParams)
          : url.pathname === "/api/__mock/invite" && req.method === "POST"
            ? mintInvite(url.searchParams)
            : url.pathname === "/api/__mock/deeptutor" && req.method === "GET"
              ? deeptutorPage(url.searchParams)
              : url.pathname.startsWith("/api/")
                ? await handleApi(req, url.pathname, url.searchParams)
                : errorResponse("not_found", "没有这个接口"));
    if (options.log) console.log(`${req.method} ${url.pathname} ${response.status}`);
    return response;
  }

  return { fetch, tick, limits };
}
