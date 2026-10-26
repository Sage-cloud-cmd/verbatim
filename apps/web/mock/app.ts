// A contract-checked stand-in for apps/api, for developing the pages before the real server exists.
// Every JSON response is parsed with the route's `response` schema before it is sent; a mismatch
// becomes a 500 so drift from the contract shows up immediately.
import {
  ApiError,
  type ApiErrorCode,
  apiErrorStatus,
  type ExportFormat,
  type LibraryItem,
  type LibrarySort,
  type Limits,
  type MediaCleared,
  type MediaRetentionDays,
  type NotesState,
  type OffsiteBackup,
  type Platform,
  type ProviderDraft,
  type ProviderKind,
  type ProviderSlot,
  type ProviderTestFailure,
  type RouteDef,
  type RouteName,
  routes,
  type SearchHit,
  type Segment,
  type SeriesDetail,
  type SeriesOverview,
  type SeriesRef,
  type SeriesSummary,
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
  formatTimestamp,
  inCategory,
  noAudioReason,
  type OrderKey,
  orderKey,
  partTitle,
  passwordWeakness,
  seriesShortName,
  seriesTag,
  splitHashtags,
  vendorOf,
} from "@verbatim/core";
import type { z } from "zod";
import { itemOrderKey } from "../src/api/items";
import { serveDownloads } from "./downloads";
import {
  audioBytesFor,
  chatModels,
  coverSvg,
  interviewLines,
  isoAgo,
  LONG_PROVIDER_MESSAGE,
  linesFor,
  MOCK_THINKING,
  type MockNotes,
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
  vendorSpeechModels,
  withoutSpeakers,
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
};
type Routes = typeof routes;

// A JSON route may also answer with a Response of its own, to set headers; it then checks the
// body against the contract itself.
type Result<N extends RouteName> = Routes[N]["response"] extends z.ZodType
  ? z.input<Routes[N]["response"]> | Response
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
   * False starts with the worker stopped: nothing moves and `health` says so, until
   * `POST /api/__mock/worker?alive=true` (mock only) starts it; `alive=false` stops it again.
   */
  workerAlive?: boolean;
  /**
   * The series to look at the series pages with (`MOCK_BILIBILI_SERIES`, `MOCK_COURSE`): the
   * admin and member get most of the sample series in every state, the member a course. Off,
   * every seeded user has only two of its parts (what the tests count on).
   */
  demoSeries?: boolean;
};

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

/**
 * Development only: a Bilibili video of 9 parts, a series in the library. With `demoSeries` (as
 * `bun run mock` starts) the admin and member have parts 1 to 4 transcribed (the admin's first three with notes, and an overview), 5 being
 * transcribed, 6, 8 and 9 queued and 7 failed; every other seeded user has part 2 (transcribed)
 * and part 7 (failed), so submitting `?p=5` there offers the rest. Every other Bilibili video
 * has one part. The member also has a course of 3 lessons (小鹅通), with no notes model set up.
 */
export const MOCK_BILIBILI_SERIES = {
  bvid: "BV1mK4y1C7Pa",
  title:
    "AI agent + Codex：自动化生成视频全流程实战分享！用Codex智能体跑通精品AI短剧全流程（附免费skill技能） #AI #Codex #漫剧",
  parts: [
    "第一节：Agent 通识课",
    "第二节：装好 Codex",
    "第三节：写第一个分镜",
    "第四节：角色设定",
    "第五节：画面风格",
    "第六节：配音与字幕",
    "第七节：剪辑合成",
    "第八节：批量出片",
    "第九节：发布与复盘",
  ],
  seeded: { ready: 2, failed: 7 },
} as const;

/** Development only: the member's course of three lessons, all transcribed, without notes. */
export const MOCK_COURSE = {
  title: "高效学习训练营 · 第一期",
  sourceUrl: "https://appabc.h5.xiaoeknow.com/p/course/column/p_mock_course",
  lessons: ["开营：怎么用好这 21 天", "番茄钟与深度工作", "费曼学习法：讲给别人听"],
} as const;

/** A series as the mock keeps it: what it is, and its overview as last written. */
type MockSeries = {
  id: string;
  ownerId: string;
  /** What it is called: the source title's short name, or the person's own name for it. */
  title: string;
  /** The source's full title. */
  sourceTitle: string;
  titleEdited: boolean;
  platform: Platform;
  sourceUrl: string | null;
  partsTotal: number | null;
  overview: {
    state: "none" | "waiting" | "writing" | "ready" | "failed";
    markdown: string | null;
    stale: boolean;
    updatedAt: string | null;
    model: string | null;
    error: string | null;
    ticks: number;
  };
};
/** How many ticks an overview takes to write. */
const OVERVIEW_TICKS = 3;

type MockLink = {
  code: string;
  ownerId: string;
  title: string | null;
  expiresAt: number;
  videoId: string | null;
};
const WORKER_SLOTS = 2;
/** Sources the server downloads itself, so their audio can always be fetched again. */
const SERVER_FETCHED = new Set<Platform>(["bilibili", "douyin", "web"]);
/**
 * The simulated model reads for a tick, thinks over a few more (its thinking grows), writes its
 * notes over a few more, then tidies up.
 */
/** How many ticks after a video is first looked at its pending speakers arrive (about 12 s). */
const SPEAKER_TICKS = 8;
const READ_TICKS = 1;
/** How much of a video is recognised per tick: a fifth, or a twenty-fifth of a long one. */
const TRANSCRIBE_STEP = 20;
const LONG_TRANSCRIBE_STEP = 4;
const LONG_DURATION_MS = 36 * 60_000;
/** Positions of the text so far are not counts, on the server either: they start well above 0. */
const SO_FAR_ROOM = 2 ** 21;
const THINK_TICKS = 4;
const WRITE_TICKS = 8;
const MAX_TOKENS_PER_KIND = 5;
const DAY = 86_400_000;
/** How many of one video's lines a search hands out before the next video's turn. */
const SEARCH_TURN = 3;

/**
 * Items of several groups, taking turns: up to `turn` of the first group's, then of the next
 * group's, round after round, each group's in its own order. Groups in the order first seen.
 */
function takingTurns<T extends { videoId: string }>(items: readonly T[], turn: number): T[] {
  const queues = new Map<string, T[]>();
  for (const item of items) queues.set(item.videoId, [...(queues.get(item.videoId) ?? []), item]);
  const out: T[] = [];
  while (out.length < items.length) {
    for (const queue of queues.values()) out.push(...queue.splice(0, turn));
  }
  return out;
}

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
    maxActiveJobsPerUser: 60,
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
  const testCalls = new Map<string, number[]>();

  // ------------------------------------------------------------ derived state

  const userById = (id: string) => users.find((u) => u.id === id) ?? null;
  const slotsOf = (userId: string) => providers.get(userId) ?? [];
  const hasLlm = (userId: string) => slotsOf(userId).some((p) => p.slot === "llm");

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
        // Like the server: how much of the audio has arrived where the source says its size (the
        // server downloads these itself); unknown otherwise.
        return {
          state: "fetching",
          progress: SERVER_FETCHED.has(v.platform) ? (t.ticks === 0 ? 35 : 80) : null,
        };
      case "transcribing":
        return { state: "transcribing", progress: t.progress };
      case "ready":
        return v.retryFailed
          ? {
              state: "ready",
              retryFailed: { code: v.retryFailed.error, detail: v.retryFailed.detail },
            }
          : { state: "ready" };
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
    return { state: "queued" };
  }

  // The previous transcript is still there to read while it is transcribed again.
  const hasTranscript = (v: MockVideo) => v.transcript.phase === "ready" || v.segments.length > 0;
  const revisionOf = (v: MockVideo) =>
    hasTranscript(v) ? Math.max(1, v.transcriptRevision) : null;

  function summary(v: MockVideo): VideoSummary {
    return {
      id: v.id,
      title: v.title,
      platform: v.platform,
      sourceUrl: v.sourceUrl,
      durationMs: v.durationMs,
      createdAt: v.createdAt,
      transcriptRevision: revisionOf(v),
      transcript: transcriptState(v),
      notes: notesState(v),
      coverUrl: coverUrl(v),
      series: seriesRefOf(v),
    };
  }

  // ------------------------------------------------------------ series

  const seriesList: MockSeries[] = [];
  const seriesById = (id: string) => seriesList.find((s) => s.id === id) ?? null;
  const partsOf = (s: MockSeries) =>
    videos
      .filter((v) => v.ownerId === s.ownerId && v.series?.id === s.id)
      .sort((a, b) => (a.series?.index ?? 0) - (b.series?.index ?? 0));

  function seriesRefOf(v: MockVideo): SeriesRef | null {
    const s = v.series ? seriesById(v.series.id) : null;
    if (!s || !v.series) return null;
    return { id: s.id, title: s.title, index: v.series.index, total: s.partsTotal };
  }

  function newSeries(
    ownerId: string,
    what: Pick<MockSeries, "sourceTitle" | "platform" | "sourceUrl" | "partsTotal">,
  ): MockSeries {
    const s: MockSeries = {
      id: randomId("s"),
      ownerId,
      ...what,
      title: seriesShortName(what.sourceTitle),
      titleEdited: false,
      overview: {
        state: "none",
        markdown: null,
        stale: false,
        updatedAt: null,
        model: null,
        error: null,
        ticks: 0,
      },
    };
    seriesList.push(s);
    return s;
  }

  /** Like the server: a series stands for its parts in the library while it has any. */
  function seriesSummaryOf(s: MockSeries): SeriesSummary | null {
    const parts = partsOf(s).map(summary);
    if (parts.length === 0) return null;
    const lengths = parts.flatMap((v) => (v.durationMs === null ? [] : [v.durationMs]));
    const created = parts.map((v) => v.createdAt).sort();
    const state = (v: VideoSummary) => v.transcript.state;
    return {
      id: s.id,
      title: s.title,
      sourceTitle: s.sourceTitle === s.title ? null : s.sourceTitle,
      titleEdited: s.titleEdited,
      platform: s.platform,
      sourceUrl: s.sourceUrl,
      partsTotal: s.partsTotal,
      parts: {
        inLibrary: parts.length,
        ready: parts.filter((v) => state(v) === "ready").length,
        active: parts.filter((v) => ["queued", "fetching", "transcribing"].includes(state(v)))
          .length,
        failed: parts.filter((v) => state(v) === "failed").length,
      },
      durationMs: lengths.length === 0 ? null : lengths.reduce((a, b) => a + b, 0),
      coverUrl: parts.find((v) => v.coverUrl !== null)?.coverUrl ?? null,
      createdAt: created[0] ?? new Date().toISOString(),
      updatedAt: created.at(-1) ?? new Date().toISOString(),
    };
  }

  /** Like the server: with no notes model, or no part with notes, there is no overview to write. */
  function overviewOf(s: MockSeries): SeriesOverview {
    const { ticks: _, ...overview } = s.overview;
    if (!hasLlm(s.ownerId))
      return { ...overview, state: "none", error: "还没配写笔记的模型，配好后会自动写整套概览" };
    if (overview.state === "none" && !partsOf(s).some((v) => v.notes))
      return { ...overview, error: null };
    return overview;
  }

  function seriesDetail(s: MockSeries): SeriesDetail {
    const series = seriesSummaryOf(s) ?? fail("not_found", "没有这个合集");
    return {
      series,
      overview: overviewOf(s),
      parts: partsOf(s).map((v) => ({
        index: v.series?.index ?? 1,
        video: summary(v),
        notes: v.notes
          ? {
              markdown: v.notes.markdown,
              revision: v.notes.revision,
              edited: v.notes.edited,
              stale: v.notes.stale,
            }
          : null,
      })),
    };
  }

  const ownSeries = (me: MockUser, id: string): MockSeries => {
    const s = seriesById(id);
    return s && s.ownerId === me.id && partsOf(s).length > 0
      ? s
      : fail("not_found", "没有这个合集");
  };

  /** A part's notes were written again: the overview is to be written again shortly. */
  function partNotesChanged(v: MockVideo) {
    const s = v.series ? seriesById(v.series.id) : null;
    if (!s || !hasLlm(s.ownerId)) return;
    s.overview = { ...s.overview, state: "waiting", stale: s.overview.markdown !== null, ticks: 0 };
  }

  /** The overview as the person's model would write it: what the series covers, one line a part. */
  function writeOverview(s: MockSeries) {
    const parts = partsOf(s).filter((v) => v.notes);
    const name = (v: MockVideo) => splitHashtags(v.title).text || v.title;
    s.overview = {
      state: "ready",
      markdown: [
        `这套课一共 ${s.partsTotal ?? parts.length} 节，下面是已有笔记的 ${parts.length} 节：从概念讲起，再一步步动手做出完整作品。前几节打基础，后面几节讲批量和发布。`,
        "",
        ...parts.map((v) => `- **第 ${v.series?.index} 节 ${name(v)}**：${partGist(v)}`),
      ].join("\n"),
      stale: false,
      updatedAt: new Date().toISOString(),
      model: slotsOf(s.ownerId).find((p) => p.slot === "llm")?.model ?? null,
      error: null,
      ticks: 0,
    };
  }

  const partGist = (v: MockVideo) =>
    v.notes?.markdown.split("\n").find((line) => line.trim() !== "" && !line.startsWith("#")) ?? "";

  function tickOverviews() {
    for (const s of seriesList) {
      const o = s.overview;
      if (o.state === "waiting") s.overview = { ...o, state: "writing", ticks: 0 };
      else if (o.state === "writing") {
        if (o.ticks + 1 >= OVERVIEW_TICKS) writeOverview(s);
        else s.overview = { ...o, ticks: o.ticks + 1 };
      }
    }
  }

  /** The sample Bilibili series of a person, made the first time one of its parts comes in. */
  function bilibiliSeriesOf(ownerId: string): MockSeries {
    const url = bilibiliPartUrl(MOCK_BILIBILI_SERIES.bvid, 1);
    return (
      seriesList.find((s) => s.ownerId === ownerId && s.sourceUrl === url) ??
      newSeries(ownerId, {
        sourceTitle: MOCK_BILIBILI_SERIES.title,
        platform: "bilibili",
        sourceUrl: url,
        partsTotal: MOCK_BILIBILI_SERIES.parts.length,
      })
    );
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

  /** Like the server: it fetches Bilibili, Douyin and links; the rest need the original or audio. */
  const transcribeAgain = (v: MockVideo) =>
    SERVER_FETCHED.has(v.platform) || v.original || mediaAvailable(v);

  function detail(v: MockVideo): VideoDetail {
    const revision = revisionOf(v);
    const media = mediaAvailable(v);
    const expiry = mediaExpiry(v);
    return {
      ...summary(v),
      language: v.language,
      transcriptInfo:
        revision === null
          ? null
          : {
              origin: v.origin,
              engine: v.origin === "asr" ? "dashscope/qwen-audio-3.1-asr-flash" : null,
              segmentCount: v.segments.length,
              revision,
              ...(v.speakersPending ? { speakersPending: true } : {}),
              ...(v.gaps?.length ? { gaps: v.gaps } : {}),
              ...(v.speakersMissing ? { speakersMissing: v.speakersMissing } : {}),
            },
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
      fail(
        "limit_reached",
        `排队和转录中的视频最多 ${limits.maxActiveJobsPerUser} 个，请等前面的转完再提交`,
      );
  }

  function enqueueTranscript(v: MockVideo) {
    v.transcript = { phase: "queued", queuedAt: Date.now() };
  }

  // ------------------------------------------------------------ simulated worker

  let workerAlive = options.workerAlive ?? true;
  let workerSeenAt = Date.now();

  /** Advances every job by one step, like a worker with two slots would over a second or two. */
  function tick() {
    if (!workerAlive) return;
    workerSeenAt = Date.now();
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
          // Like the server: a transcription again that fails leaves the earlier transcript as
          // it was, readable, and says why; only a first one fails the video.
          if (v.segments.length > 0) {
            v.transcript = { phase: "ready" };
            v.retryFailed = { error: v.failWith, detail: null };
          } else {
            v.transcript = { phase: "failed", error: v.failWith, detail: null };
          }
          continue;
        }
        v.durationMs ??= isLong(v)
          ? LONG_DURATION_MS
          : 6 * 60_000 + Math.floor(Math.random() * 6 * 60_000);
        v.transcript = t.ticks >= 1 ? { phase: "transcribing", progress: 0 } : { ...t, ticks: 1 };
      } else if (t.phase === "transcribing") {
        const step = isLong(v) ? LONG_TRANSCRIBE_STEP : TRANSCRIBE_STEP;
        const progress = Math.min(100, t.progress + step);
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
          const model = slotsOf(v.ownerId).find((p) => p.slot === "llm")?.model ?? null;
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
          partNotesChanged(v);
        }
      }
    }
    // Voices told apart a while after the text: the segments again, each with its speaker, as a
    // new revision, and the notes rewritten from it (kept, and marked stale, when edited by hand).
    for (const v of videos) {
      const pending = v.speakersPending;
      if (!pending?.seen) continue;
      pending.ticks += 1;
      if (pending.ticks < SPEAKER_TICKS) continue;
      delete v.speakersPending;
      if (v.transcript.phase !== "ready") continue;
      v.segments = makeSegments(v.durationMs ?? 6 * 60_000, v.script ?? interviewLines);
      v.transcriptRevision += 1;
      if (v.notes?.edited) v.notes.stale = true;
      else if (hasLlm(v.ownerId)) v.notesJob = { phase: "queued", queuedAt: Date.now() };
    }
    tickOverviews();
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

  /** A source named "…long…" is a 36-minute video that takes its time to be recognised. */
  const isLong = (v: MockVideo) => v.sourceKey.toLowerCase().includes("long");

  /**
   * What a transcription of `v` hears. A source named "…speakers…" plays 百炼: the text first, its
   * speakers a few ticks later.
   */
  function heardIn(v: MockVideo) {
    const language = v.language ?? (v.platform === "youtube" ? "en" : "zh");
    const speakersLater = v.sourceKey.toLowerCase().includes("speakers");
    const lines = v.script ?? (speakersLater ? interviewLines : linesFor(v.platform, language));
    return { language, speakersLater, lines };
  }

  /**
   * The sentences recognised so far of a video being transcribed: the beginning of what its
   * transcript will be, as far as the progress has got, without speakers. None in any other state.
   */
  function heardSoFar(v: MockVideo): Segment[] {
    const t = v.transcript;
    if (t.phase !== "transcribing" || v.durationMs === null) return [];
    const reached = (v.durationMs * t.progress) / 100;
    return makeSegments(v.durationMs, withoutSpeakers(heardIn(v).lines)).filter(
      (s) => s.endMs <= reached,
    );
  }

  function finishTranscript(v: MockVideo) {
    const duration = v.durationMs ?? 6 * 60_000;
    const { language, speakersLater, lines } = heardIn(v);
    v.language ??= language;
    if (speakersLater) {
      v.script ??= interviewLines;
      v.speakersPending = { seen: true, ticks: 0 };
    }
    v.segments = makeSegments(duration, speakersLater ? withoutSpeakers(lines) : lines);
    v.transcript = { phase: "ready" };
    v.transcriptRevision += 1;
    // A transcript made whole by this attempt: nothing missing, nothing failed.
    delete v.retryFailed;
    delete v.gaps;
    delete v.speakersMissing;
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

  function recognize(raw: string): {
    platform: Platform;
    key: string;
    title: string;
    /** The address the video is known by, when the server rewrites it. */
    canonical?: string;
  } {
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
    // The server's own sentence (EXTENSION_ONLY in apps/api/src/library/library.ts).
    if (is("xiaoeknow.com") || is("xiaoe-tech.com") || is("youtube.com") || is("youtu.be"))
      fail(
        "unsupported_source",
        "小鹅通和 YouTube 的视频要在电脑上用 Verbatim 浏览器扩展导入；手机上请先录屏再上传。",
      );
    if (is("bilibili.com") || is("b23.tv")) {
      const video = /\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/.exec(url.pathname)?.[1];
      if (video) {
        // Like the server: one video per part, known by `?p=` from the second part on.
        const p = bilibiliPage(url);
        const series = bilibiliSeries(video);
        return {
          platform: "bilibili",
          key: `bilibili:${video.toLowerCase()}:p${p}`,
          title: series?.[p - 1]?.title ?? `B 站视频 ${video}`,
          canonical: bilibiliPartUrl(video, p),
        };
      }
      const bvid =
        /\/video\/(BV[0-9A-Za-z]+)/.exec(url.pathname)?.[1] ?? `BV1${url.pathname.slice(1, 10)}`;
      return { platform: "bilibili", key: `bilibili:${bvid}`, title: `B 站视频 ${bvid}` };
    }
    if (is("douyin.com") || is("iesdouyin.com")) {
      // Like the server: a work's own page, a share page, an overlay's `modal_id`, a short link.
      const id =
        /\/(?:video|note|slides)\/([0-9]{8,32})/.exec(url.pathname)?.[1] ??
        /^[0-9]{8,32}$/.exec(url.searchParams.get("modal_id") ?? "")?.[0] ??
        (host === "v.douyin.com" ? url.pathname.replaceAll("/", "") : "");
      if (id === "") fail("unsupported_source", "无法识别这个链接");
      return { platform: "douyin", key: `douyin:${id}`, title: `抖音视频 ${id}` };
    }
    const lesson = /^\/upload\/videos\/\d{4}\/\d{2}\/([0-9a-f]{32}(?:_[a-z0-9]{1,8})?)\.mp4$/i.exec(
      url.pathname,
    )?.[1];
    if (host === "img.ixuecheng.cn" && lesson) {
      return {
        platform: "xuecheng",
        key: `xuecheng:${lesson.toLowerCase()}`,
        title: "学丞课程视频",
      };
    }
    const name = decodeURIComponent(url.pathname.split("/").pop() ?? "") || url.hostname;
    return { platform: "web", key: `web:${url.href}`, title: name };
  }

  // ------------------------------------------------------------ Bilibili parts

  function bilibiliPage(url: URL): number {
    const page = Number.parseInt(url.searchParams.get("p") ?? "1", 10);
    return Number.isFinite(page) && page > 1 ? page : 1;
  }
  const bilibiliPartUrl = (bvid: string, p: number) =>
    `https://www.bilibili.com/video/${bvid}${p > 1 ? `?p=${p}` : ""}`;

  /** The sample series' parts, named as the library names them; null for any other video. */
  function bilibiliSeries(bvid: string) {
    if (bvid !== MOCK_BILIBILI_SERIES.bvid) return null;
    return MOCK_BILIBILI_SERIES.parts.map((name, i) => ({
      p: i + 1,
      title: partTitle(MOCK_BILIBILI_SERIES.title, name),
      durationMs: (12 + ((i * 7) % 15)) * 60_000,
    }));
  }

  /** Like the server's: a Bilibili video's parts, and the person's video for each. */
  function bilibiliParts(me: MockUser, pageUrl: string) {
    let url: URL;
    try {
      url = new URL(pageUrl);
    } catch {
      return fail("validation_failed", "链接格式不对");
    }
    const host = url.hostname.toLowerCase();
    const bvid = /\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/.exec(url.pathname)?.[1];
    if (!(host === "bilibili.com" || host.endsWith(".bilibili.com")) || !bvid)
      return fail("unsupported_source", "不是 B 站视频");
    const own = (p: number) => {
      const key = `bilibili:${bvid.toLowerCase()}:p${p}`;
      return videos.find((v) => v.ownerId === me.id && v.sourceKey === key) ?? null;
    };
    const series = bilibiliSeries(bvid);
    const title = series ? MOCK_BILIBILI_SERIES.title : (own(1)?.title ?? `B 站视频 ${bvid}`);
    const parts = (series ?? [{ p: 1, title, durationMs: null }]).map((part) => {
      const v = own(part.p);
      return { ...part, pageUrl: bilibiliPartUrl(bvid, part.p), video: v ? summary(v) : null };
    });
    return { title, tag: series ? seriesTag(title) : null, parts };
  }

  /** Every part handed over, in order, until the queue is full. */
  function importBilibiliParts(me: MockUser, pageUrl: string) {
    const before = bilibiliParts(me, pageUrl);
    let queued = 0;
    let existing = 0;
    let limitReached = false;
    for (const part of before.parts) {
      const failed = part.video?.transcript.state === "failed";
      if (part.video && !failed) {
        existing++;
        continue;
      }
      if (activeJobs(me.id) >= limits.maxActiveJobsPerUser) {
        limitReached = true;
        continue;
      }
      createFromSource(me, part.pageUrl, part.title);
      queued++;
    }
    return { ...bilibiliParts(me, pageUrl), queued, existing, limitReached };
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
      sourceUrl: source.canonical ?? sourceUrl,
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
      // The server keeps Bilibili's cover when it reads the video and takes a frame of a Douyin
      // one; a stand-in picture here.
      cover:
        source.platform === "bilibili"
          ? { label: "B 站视频", shade: videos.length }
          : source.platform === "douyin"
            ? { label: "抖音视频", shade: videos.length }
            : null,
    };
    // A part of the sample Bilibili series goes into its series, as the server's would.
    const bvid = /\/video\/(BV[0-9A-Za-z]{10})/.exec(v.sourceUrl ?? "")?.[1];
    if (v.platform === "bilibili" && bvid === MOCK_BILIBILI_SERIES.bvid && v.sourceUrl) {
      const index = bilibiliPage(new URL(v.sourceUrl));
      v.series = { id: bilibiliSeriesOf(me.id).id, index };
      v.title =
        title ?? partTitle(MOCK_BILIBILI_SERIES.title, MOCK_BILIBILI_SERIES.parts[index - 1] ?? "");
    }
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
        speakers: p.speakers === true,
        refused: p.refused ?? null,
        keyHint: p.apiKey.slice(-4),
        updatedAt: p.updatedAt,
      })),
    };
  }

  /**
   * The key a draft would use, by the server's rule: its own; else the slot's stored one; else the
   * one stored in the slot `keyFrom` names. A stored key counts only while the slot holding it is
   * for the draft's provider and baseUrl.
   */
  function keyFor(
    userId: string,
    slot: ProviderSlot,
    draft: Pick<ProviderDraft, "provider" | "baseUrl" | "apiKey" | "keyFrom">,
  ): string {
    if (draft.provider === "openai_compatible" && !draft.baseUrl)
      fail("validation_failed", "OpenAI 兼容接口需要填写接口地址");
    if (draft.apiKey) return draft.apiKey;
    const baseUrl = draft.provider === "openai_compatible" ? draft.baseUrl : null;
    const keyIn = (asked: ProviderSlot | undefined) => {
      const stored = slotsOf(userId).find((p) => p.slot === asked);
      return stored && stored.provider === draft.provider && stored.baseUrl === baseUrl
        ? stored.apiKey
        : null;
    };
    return keyIn(slot) ?? keyIn(draft.keyFrom) ?? fail("validation_failed", "请填写 Key");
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

  /** What a provider lists for a slot: for speech, each listed vendor its own models. */
  function modelsFor(
    slot: ProviderSlot,
    setting: { provider: ProviderKind; baseUrl: string | null },
  ): readonly string[] {
    if (slot === "llm") return chatModels;
    const vendor = vendorOf(setting);
    return (vendor && vendorSpeechModels[vendor.id]) || speechModels;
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

  /** Notes of one part of a series, with times to jump to. */
  function partNotes(v: MockVideo): MockNotes {
    const at = (i: number) =>
      formatTimestamp(v.segments[Math.min(i, v.segments.length - 1)]?.startMs ?? 0);
    const name = splitHashtags(v.title).text;
    return {
      markdown: [
        `# 把「${name.replace(/^第.节：/, "")}」这一步走通`,
        "先说为什么要做，再一步步演示，最后留一个小练习。",
        "",
        `## 为什么先做这一步 [${at(0)} ~ ${at(3)}]`,
        "- **少走弯路**：先把环境和目标定清楚，后面每一节都能接着用。",
        "- **看得见结果**：每一步做完都能马上看到效果，方便检查。",
        "",
        `## 动手演示 [${at(3)} ~ ${at(9)}]`,
        "1. 照着画面里的设置改一遍，记下自己卡住的地方。",
        "2. 把结果和老师的对比一下，差在哪里就回到对应的时间点再看。",
        "",
        `## 小练习 [${at(9)} ~ ${formatTimestamp(v.segments.at(-1)?.endMs ?? 0)}]`,
        "用今天学到的方法做一个自己的小例子，下一节会用到。",
      ].join("\n"),
      revision: 1,
      edited: false,
      model: slotsOf(v.ownerId).find((p) => p.slot === "llm")?.model ?? null,
      stale: false,
      updatedAt: new Date().toISOString(),
    };
  }

  // The sample series is in each library already. The admin and member have most of it, in every
  // state; everybody else has one part transcribed and one failed.
  for (const user of users) {
    const { bvid, seeded } = MOCK_BILIBILI_SERIES;
    const full = options.demoSeries === true && (user.id === "u_admin" || user.id === "u_member");
    const shape: Record<number, "ready" | "notes" | "noNotes" | "busy" | "queued" | "failed"> = full
      ? { 1: "notes", 2: "notes", 3: "notes", 4: "noNotes", 5: "busy", 6: "queued", 7: "failed" }
      : { [seeded.ready]: "ready", [seeded.failed]: "failed" };
    if (full) Object.assign(shape, { 8: "queued", 9: "queued" });
    const ordered = Object.entries(shape).sort(([a], [b]) => Number(b) - Number(a));
    for (const [p, state] of ordered) {
      const v = ownVideo(user, createFromSource(user, bilibiliPartUrl(bvid, Number(p))).video.id);
      // Added one after another, the first part longest ago.
      v.createdAt = new Date(Date.now() - (2 * 3_600_000 - Number(p) * 60_000)).toISOString();
      if (state === "ready" || state === "notes" || state === "noNotes") {
        v.durationMs = (9 + ((Number(p) * 5) % 9)) * 60_000;
        finishTranscript(v);
        if (state === "notes") v.notesJob = null;
        // As the person's real fourth part: the notes stopped short and were judged failed.
        if (state === "noNotes" && v.notesJob)
          v.notesJob = { phase: "failed", error: "llm_failed", detail: "笔记没写到结尾" };
        v.cover = { label: `第 ${p} 节`, shade: Number(p) };
        if (state === "notes" && hasLlm(user.id)) v.notes = partNotes(v);
      } else if (state === "busy") {
        v.durationMs = 15 * 60_000;
        v.transcript = { phase: "transcribing", progress: 40 };
      } else if (state === "failed") {
        v.transcript = { phase: "failed", error: "download_failed", detail: null };
      }
    }
    const s = bilibiliSeriesOf(user.id);
    if (partsOf(s).some((v) => v.notes)) writeOverview(s);
  }

  // The member's course: three lessons, transcribed, and no notes model to write notes with.
  {
    const member = users.find((u) => u.id === "u_member");
    if (member && options.demoSeries) {
      const course = newSeries(member.id, {
        sourceTitle: MOCK_COURSE.title,
        platform: "xiaoe",
        sourceUrl: MOCK_COURSE.sourceUrl,
        partsTotal: MOCK_COURSE.lessons.length,
      });
      MOCK_COURSE.lessons.forEach((lesson, i) => {
        const id = randomId("v");
        const v: MockVideo = {
          id,
          ownerId: member.id,
          title: partTitle(MOCK_COURSE.title, lesson),
          platform: "xiaoe",
          sourceUrl: `${MOCK_COURSE.sourceUrl}?lesson=${i + 1}`,
          sourceKey: `xiaoe:mock-course:${i + 1}`,
          durationMs: (18 + i * 7) * 60_000,
          createdAt: new Date(Date.now() - (3 - i) * 86_400_000).toISOString(),
          language: null,
          transcript: { phase: "queued", queuedAt: 0 },
          failWith: null,
          origin: "asr",
          segments: [],
          transcriptRevision: 0,
          notes: null,
          notesJob: null,
          mediaKeptAt: null,
          audioBytes: 0,
          original: false,
          cover: null,
          series: { id: course.id, index: i + 1 },
        };
        videos.push(v);
        finishTranscript(v);
      });
    }
  }

  const handlers: Handlers = {
    health: () => ({
      ok: true,
      version: "mock",
      worker: { alive: workerAlive, lastSeenAt: new Date(workerSeenAt).toISOString() },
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
    // Like the server: the same filter and order, a series' parts folded into one item that
    // shows when any of its parts would, except under 处理中 and 失败.
    listLibraryItems: ({ me, query }) => {
      const { sort, category } = query;
      const after = query.cursor === undefined ? null : readCursor(query.cursor, sort);
      if (query.cursor !== undefined && !after) fail("validation_failed", "cursor 无效");
      const folds = category !== "active" && category !== "failed";
      const shown = new Set<string>();
      const items: LibraryItem[] = [];
      for (const v of videos.filter((x) => x.ownerId === me.id)) {
        const video = summary(v);
        if (!inCategory(video, category)) continue;
        const s = folds && v.series ? seriesById(v.series.id) : null;
        if (!s) {
          items.push({ kind: "video", video });
          continue;
        }
        if (shown.has(s.id)) continue;
        shown.add(s.id);
        const folded = seriesSummaryOf(s);
        if (folded) items.push({ kind: "series", series: folded });
      }
      const listed = items
        .map((item) => ({ item, key: itemOrderKey(item, sort) }))
        .sort((a, b) => compareOrder(a.key, b.key, sort));
      const rest = after ? listed.filter(({ key }) => compareOrder(key, after, sort) > 0) : listed;
      const page = rest.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(({ item }) => item),
        nextCursor: rest.length > query.limit && last ? writeCursor(last.key, sort) : null,
        total: listed.length,
      };
    },
    getSeries: ({ me, params }) => seriesDetail(ownSeries(me, params.id)),
    renameSeries: ({ me, params, body }) => {
      const s = ownSeries(me, params.id);
      // Like the server: an empty name goes back to the one taken from the source.
      const name = body.title.trim();
      s.titleEdited = name !== "";
      s.title = name || seriesShortName(s.sourceTitle);
      return seriesSummaryOf(s) ?? fail("not_found", "没有这个合集");
    },
    regenerateSeriesOverview: ({ me, params }) => {
      const s = ownSeries(me, params.id);
      if (!partsOf(s).some((v) => v.notes)) fail("conflict", "还没有一节有笔记");
      if (hasLlm(me.id)) s.overview = { ...s.overview, state: "writing", ticks: 0 };
      return overviewOf(s);
    },
    exportSeries: ({ me, params, query }) => {
      const s = ownSeries(me, params.id);
      const ready = partsOf(s).filter((v) => v.transcript.phase === "ready");
      if (ready.length === 0) fail("conflict", "还没有一节转录完成");
      const body = ready
        .map((v) => `# 第 ${v.series?.index} 节 ${v.title}\n\n${renderExport(v, query.format)}`)
        .join("\n\n");
      const name = `${s.title}.${query.format}`;
      return new Response(body, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="export.${query.format}"; filename*=UTF-8''${encodeURIComponent(name)}`,
        },
      });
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
    getVideo: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      // Speakers still pending arrive a few ticks after the video is first looked at.
      if (v.speakersPending) v.speakersPending.seen = true;
      return detail(v);
    },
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
      // The attempt that failed is over: the new one says how it goes.
      delete v.retryFailed;
      enqueueTranscript(v);
      return summary(v);
    },
    // Like the server: a request that names its revision fails with `conflict` once the
    // transcript has moved on, and its answer may be kept by the browser for good.
    getTranscript: ({ me, params, query }) => {
      const v = ownVideo(me, params.id);
      const revision = revisionOf(v);
      if (query.expectedRevision !== undefined && query.expectedRevision !== revision)
        fail("conflict", "转录已经更新");
      const inRange = v.segments.filter(
        (s) =>
          (query.fromMs === undefined || s.endMs > query.fromMs) &&
          (query.toMs === undefined || s.startMs < query.toMs),
      );
      const start = query.cursor ? Number(query.cursor) : 0;
      const segments = inRange.slice(start, start + query.limit);
      const next = start + query.limit < inRange.length ? String(start + query.limit) : null;
      const page = routes.getTranscript.response.parse({
        segments,
        totalSegments: v.segments.length,
        revision,
        nextCursor: next,
      });
      return json(
        page,
        query.expectedRevision === undefined
          ? {}
          : { headers: { "Cache-Control": "private, max-age=31536000, immutable" } },
      );
    },
    // Like the server: only while the video is being transcribed, a few sentences more with
    // every tick, and gone the moment the transcript is there.
    getTextSoFar: ({ me, params, query }) => {
      const v = ownVideo(me, params.id);
      const heard = heardSoFar(v);
      const durationMs = v.durationMs;
      const transcriptRevision = revisionOf(v);
      if (heard.length === 0) {
        const nothing = { segments: [], next: 0, fromStart: true, coveredMs: 0 };
        return { ...nothing, durationMs, transcriptRevision };
      }
      // Each transcription's positions are its own: one from an earlier run is not continued.
      const base = (v.transcriptRevision + 1) * SO_FAR_ROOM;
      const held = query.after - base;
      const continues = held >= 0 && held <= heard.length;
      return {
        segments: heard.slice(continues ? held : 0),
        next: base + heard.length,
        fromStart: !continues,
        coveredMs: heard.at(-1)?.endMs ?? 0,
        durationMs,
        transcriptRevision,
      };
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
      // Like the server: an edit by hand marks the series' overview as written from older notes.
      const s = v.series ? seriesById(v.series.id) : null;
      if (s?.overview.state === "ready") s.overview = { ...s.overview, stale: true };
      return v.notes;
    },
    regenerateNotes: ({ me, params }) => {
      const v = ownVideo(me, params.id);
      if (v.transcript.phase !== "ready") fail("conflict", "转录还没完成");
      if (!hasLlm(me.id)) fail("validation_failed", "请先在设置里配置写笔记的模型");
      // Like the server: notes already being written are not started again, and that is no error
      // (the page may send this twice while the server restarts).
      if (v.notesJob?.phase === "queued" || v.notesJob?.phase === "generating") return summary(v);
      v.notesJob = { phase: "queued", queuedAt: Date.now() };
      return summary(v);
    },
    search: ({ me, query }) => {
      // Like the server (searchPage in packages/db/src/search.ts): newest video first, spoken
      // order within a video; across the library the titles come before the lines, and the
      // lines take turns across videos (a few of one video's, then the next video's), with each
      // video's count in `videos`; within one video the lines before its title. Pages are cut by
      // position, `total` counts every hit.
      const q = query.q.toLowerCase();
      const own = videos
        .filter(
          (x) => x.ownerId === me.id && (query.videoId === undefined || x.id === query.videoId),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : -1));
      const titles: SearchHit[] = own
        .filter((v) => v.title.toLowerCase().includes(q))
        .map((v) => ({
          videoId: v.id,
          title: v.title,
          platform: v.platform,
          sourceUrl: v.sourceUrl,
          coverUrl: coverUrl(v),
          series: seriesRefOf(v),
          match: "title",
          startMs: null,
          snippet: v.title,
        }));
      const lines: SearchHit[] = own.flatMap((v) =>
        v.segments.flatMap((s): SearchHit[] => {
          const at = s.text.toLowerCase().indexOf(q);
          if (at < 0) return [];
          const from = Math.max(0, at - 20);
          const snippet = `${from > 0 ? "…" : ""}${s.text.slice(from, at + q.length + 30)}`;
          return [
            {
              videoId: v.id,
              title: v.title,
              platform: v.platform,
              sourceUrl: v.sourceUrl,
              coverUrl: coverUrl(v),
              series: seriesRefOf(v),
              match: "transcript",
              startMs: s.startMs,
              snippet,
            },
          ];
        }),
      );
      const all =
        query.videoId === undefined
          ? [...titles, ...takingTurns(lines, SEARCH_TURN)]
          : [...lines, ...titles];
      let offset = 0;
      if (query.cursor !== undefined) {
        try {
          offset = Number(atob(query.cursor).replace("offset:", ""));
        } catch {
          offset = Number.NaN;
        }
        if (!Number.isSafeInteger(offset) || offset < 0) fail("validation_failed", "cursor 无效");
      }
      const hits = all.slice(offset, offset + query.limit);
      const next = offset + hits.length;
      const counts = new Map<string, { videoId: string; title: string; hits: number }>();
      for (const hit of all) {
        const counted = counts.get(hit.videoId) ?? {
          videoId: hit.videoId,
          title: hit.title,
          hits: 0,
        };
        counted.hits += 1;
        counts.set(hit.videoId, counted);
      }
      return {
        hits,
        total: all.length,
        nextCursor: next < all.length ? btoa(`offset:${next}`) : null,
        ...(query.videoId === undefined
          ? { videos: [...counts.values()].sort((a, b) => b.hits - a.hits).slice(0, 50) }
          : {}),
      };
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
    listBilibiliParts: ({ me, query }) => bilibiliParts(me, query.pageUrl),
    importBilibiliParts: ({ me, body }) => importBilibiliParts(me, body.pageUrl),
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
        speakers: params.slot !== "llm" && body.provider === "dashscope" && body.speakers === true,
        apiKey,
        updatedAt: new Date().toISOString(),
      };
      providers.set(me.id, [...slotsOf(me.id).filter((p) => p.slot !== params.slot), next]);
      return providerSettings(me.id);
    },
    deleteProvider: ({ me, params }) => {
      // As the server does: deleting 先用 moves a stored 兜底 up.
      const left = slotsOf(me.id).filter((p) => p.slot !== params.slot);
      providers.set(
        me.id,
        params.slot === "asr_primary"
          ? left.map((p) => (p.slot === "asr_backup" ? { ...p, slot: "asr_primary" } : p))
          : left,
      );
      return providerSettings(me.id);
    },
    swapSpeechProviders: ({ me }) => {
      const mine = slotsOf(me.id);
      if (!mine.some((p) => p.slot === "asr_primary") || !mine.some((p) => p.slot === "asr_backup"))
        fail("validation_failed", "要先配好两家语音识别，才能调换先后");
      const other = { asr_primary: "asr_backup", asr_backup: "asr_primary" } as const;
      providers.set(
        me.id,
        mine.map((p) => (p.slot === "llm" ? p : { ...p, slot: other[p.slot] })),
      );
      return providerSettings(me.id);
    },
    testProvider: async ({ me, params, body }) => {
      throttleTests(me.id);
      const key = keyFor(me.id, params.slot, body);
      await Bun.sleep(900);
      const refused = providerRefusal(body.baseUrl, key);
      if (refused) return refused;
      const known = modelsFor(params.slot, body);
      return {
        ok: true,
        modelMissing: !known.includes(body.model),
        heard: params.slot === "llm" ? "好" : "今天天气很好，我们一起学习英语。",
        ...apiBase(body),
      };
    },
    listProviderModels: async ({ me, params, body }) => {
      throttleTests(me.id);
      const key = keyFor(me.id, params.slot, body);
      await Bun.sleep(600);
      const refused = providerRefusal(body.baseUrl, key);
      if (refused) return refused;
      const models = [...modelsFor(params.slot, body)];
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

  /** The account an email names, however it was typed: the server trims and lowercases it. */
  const userByEmail = (email: unknown) =>
    users.find((u) => u.email.toLowerCase() === String(email).trim().toLowerCase());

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
        const user = userByEmail(email);
        if (!user || user.password !== password)
          return authError(401, "INVALID_EMAIL_OR_PASSWORD", "Invalid email or password");
        if (user.disabled)
          return authError(403, "BANNED_USER", "You have been banned from this application");
        // Like the server (apps/api auth-gate): the right password, when it is too easy to
        // guess, signs nobody in. The words are the server's, written for a page without the
        // pane that replaces it.
        const weak = passwordWeakness(user.password, user);
        if (weak)
          return authError(
            403,
            "PASSWORD_TOO_WEAK",
            `这个密码${weak}，要先换一个才能登录。页面上没有出现换密码的输入框时，请刷新一次页面。`,
          );
        const token = crypto.randomUUID();
        sessions.set(token, user.id);
        return json(
          { redirect: false, token, user: authUser(user) },
          {
            headers: { "Set-Cookie": `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax` },
          },
        );
      }
      // Ours on the server too, not Better Auth's: the way out for someone sign-in turned away.
      // In the server's order, without its cap on wrong guesses.
      case "/replace-weak-password": {
        const { email, password, newPassword } = body as Record<string, unknown>;
        if (
          typeof email !== "string" ||
          typeof password !== "string" ||
          typeof newPassword !== "string"
        )
          return authError(400, "VALIDATION_ERROR", "请填写邮箱、现在的密码和新密码");
        if (newPassword.length < 10 || newPassword.length > 200)
          return authError(400, "VALIDATION_ERROR", "新密码需要 10 到 200 个字符");
        const early = passwordWeakness(newPassword, { email: email.trim().toLowerCase() });
        if (early) return authError(400, "PASSWORD_TOO_WEAK", `新密码${early}`);
        const user = userByEmail(email);
        if (!user || user.password !== password)
          return authError(401, "INVALID_EMAIL_OR_PASSWORD", "Invalid email or password");
        if (user.disabled)
          return authError(403, "BANNED_USER", "You have been banned from this application");
        if (!passwordWeakness(password, user))
          return authError(400, "VALIDATION_ERROR", "这个密码不用更换，请直接登录。");
        const weak = passwordWeakness(newPassword, user);
        if (weak) return authError(400, "PASSWORD_TOO_WEAK", `新密码${weak}`);
        user.password = newPassword;
        for (const [s, uid] of sessions) if (uid === user.id) sessions.delete(s);
        return json({ ok: true });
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
      const result = await handler({ params: params.data, query: query.data, body, me, req });
      if (result instanceof Response) return result;
      if (def.response === "empty") return new Response(null, { status: 204 });
      if (typeof def.response === "string") return errorResponse("internal", "mock 缺少响应");
      const checked = def.response.safeParse(result);
      if (!checked.success) {
        console.error(`[mock] ${name} response does not match the contract`, checked.error.issues);
        return errorResponse("internal", "mock 响应不符合契约");
      }
      return json(checked.data);
    } catch (error) {
      if (error instanceof Failure) return errorResponse(error.code, error.message);
      console.error(`[mock] ${name} failed`, error);
      return errorResponse("internal", "mock 内部错误");
    }
  }

  const downloads = serveDownloads(
    options.extensionLatest === undefined ? "0.2.2" : options.extensionLatest,
  );

  /** Development only: stops or starts the simulated worker (see `MockOptions.workerAlive`). */
  function setWorker(alive: boolean): Response {
    workerAlive = alive;
    return json({ worker: { alive } });
  }

  async function fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (latencyMs > 0 && !url.pathname.endsWith("/media")) await Bun.sleep(latencyMs);
    const response =
      downloads(url.pathname) ??
      (url.pathname.startsWith("/api/auth/")
        ? await handleAuth(req, url.pathname.slice("/api/auth".length))
        : url.pathname === "/api/__mock/upload-link" && req.method === "POST"
          ? mintLink(url.searchParams)
          : url.pathname === "/api/__mock/worker" && req.method === "POST"
            ? setWorker(url.searchParams.get("alive") !== "false")
            : url.pathname.startsWith("/api/")
              ? await handleApi(req, url.pathname, url.searchParams)
              : errorResponse("not_found", "没有这个接口"));
    if (options.log) console.log(`${req.method} ${url.pathname} ${response.status}`);
    return response;
  }

  return { fetch, tick, limits };
}
