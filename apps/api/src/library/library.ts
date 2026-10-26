import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  BilibiliPart,
  BilibiliParts,
  BilibiliPartsImport,
  CreateVideoResponse,
  ImportRequest,
  LibraryItem,
  LibrarySort,
  SearchHit,
  SeriesInput,
  SeriesOverview,
  SeriesSummary,
  TranscriptPage,
  VideoSummary,
} from "@verbatim/contract";
import { JobErrorCode } from "@verbatim/contract";
import {
  compareOrder,
  countCategories,
  coverPath,
  DomainError,
  describeJobError,
  extractUrl,
  inCategory,
  JobFailure,
  type Library,
  NO_LINK,
  noAudioReason,
  normalizeSegments,
  type OrderKey,
  orderKey,
  type Platforms,
  partTitle,
  type RecognizedSource,
  seriesTag,
  snippet,
  titleFromFilename,
  transcribePriority,
  UNSUPPORTED_LINK,
  youtubeThumbnail,
} from "@verbatim/core";
import {
  type Conn,
  countActiveTranscriptions,
  coverFile,
  type DataPaths,
  type Db,
  deleteUpload,
  deleteVideo,
  editNotes,
  enqueueClaimedJob,
  enqueueJob,
  findNotes,
  findSeries,
  findTranscript,
  findUpload,
  findVideo,
  findVideoBySource,
  hasLlm,
  insertVideo,
  isActive,
  keptMediaFile,
  latestJobs,
  leftSeries,
  listSeriesRows,
  listVideoRows,
  markSeriesOverviewWanted,
  mediaExpiry,
  mediaRetentionMs,
  type NotesRow,
  newId,
  notesOf,
  notesRevisions,
  overviewWantedNow,
  placeInSeries,
  readSegments,
  recordTranscript,
  renameSeries,
  requestSeriesOverviewNow,
  type SeriesRow,
  searchPage,
  seriesOverviewOf,
  seriesPlaces,
  seriesVideoRows,
  storedAudio,
  updateVideo,
  type VideoRow,
  type videos,
} from "@verbatim/db";
import type { ServerLimits } from "../config";
import type { ImportDownloads } from "./import-downloads";
import { KeyedLock } from "./keyed-lock";
import { detail, summaries, summary, toNotes } from "./summaries";

export type LibraryDeps = {
  db: Db;
  platforms: Platforms;
  paths: DataPaths;
  limits: ServerLimits;
  /** Downloads the audio of an extension import once its request has been answered. */
  downloads: ImportDownloads;
  now?: () => number;
};

/**
 * Platforms whose audio the server fetches itself; the rest arrive through the extension. A Douyin
 * video may come either way: pasted as a link, or imported from its page.
 */
const SERVER_FETCHED = new Set(["bilibili", "douyin", "web", "xuecheng"]);
// True on a computer and on a phone: the web page links 「浏览器扩展」 and 「先录屏再上传」 in it.
const EXTENSION_ONLY =
  "小鹅通和 YouTube 的视频要在电脑上用 Verbatim 浏览器扩展导入；手机上请先录屏再上传。";
/** What a lesson is called until the worker (or the page it came from) says otherwise. */
const XUECHENG_PLACEHOLDER = "学丞课程视频";
const RECOGNIZE_TIMEOUT_MS = 15_000;
// Only a short link is followed over the network to be recognised: that is what took too long.
const RECOGNIZE_TIMED_OUT = "解析链接用的时间太长，请稍后再试，或粘贴完整的视频链接";

const PARTS_TIMEOUT_MS = 30_000;
/** The most parts a video is listed with (the contract's bound). */
const MAX_PARTS = 1000;

/** Why Bilibili's list of a video's parts could not be had, in the adapter's words where it has some. */
function partsFailure(error: unknown): string {
  if (error instanceof JobFailure) {
    if (error.code === "timed_out") return "B 站回答得太慢，请稍后再试";
    return error.detail ?? describeJobError(error.code);
  }
  return "暂时读不到这个视频的分 P，请稍后再试";
}

/**
 * Why following a link failed, for the person who sent it. An adapter's `JobFailure` says it in
 * words meant for them ("短链接解析失败，请稍后重试或粘贴完整链接"); anything else is not passed on.
 */
function recognitionFailure(error: unknown): string {
  if (error instanceof JobFailure) {
    if (error.code === "timed_out") return RECOGNIZE_TIMED_OUT;
    return error.detail ?? describeJobError(error.code);
  }
  return "暂时无法解析这个链接，请稍后再试";
}

/** Removes everything on disk that belongs to a video (originals and kept audio). */
export function removeVideoFiles(paths: DataPaths, videoId: string): void {
  rmSync(join(paths.sources, videoId), { recursive: true, force: true });
  rmSync(join(paths.media, videoId), { recursive: true, force: true });
  rmSync(coverFile(paths, videoId), { force: true });
}

/** The library, and a way for tests to wait for what it does in the background. */
export type LibraryService = Library & {
  /** Resolves once the series being found for videos in the background are found (or not). */
  settled(): Promise<void>;
};

export function createLibrary(deps: LibraryDeps): LibraryService {
  const { db, platforms, paths, limits, downloads } = deps;
  const now = deps.now ?? Date.now;
  const locks = new KeyedLock();
  /** Series being found for videos in the background (`placeLater`); tests wait for them. */
  const placing = new Set<Promise<void>>();

  /**
   * Every video a person has, with its status. Categories and orders are worked out from these in
   * memory: a person's library is hundreds of videos, and status comes from the job queue anyway.
   */
  function everything(userId: string): VideoSummary[] {
    return summaries(db, userId, listVideoRows(db, userId, null, Number.MAX_SAFE_INTEGER));
  }

  function owned(userId: string, id: string): VideoRow {
    const video = findVideo(db, userId, id);
    if (!video) throw new DomainError("not_found", "视频不存在");
    return video;
  }

  /**
   * The source a link names. When there is none, the person is told what went wrong in the
   * adapter's own words where it has some (a short link that could not be followed), else
   * which links are taken and the way round for the rest.
   */
  async function recognize(input: string): Promise<RecognizedSource> {
    let source: RecognizedSource | null;
    try {
      source = await platforms.recognize(input, AbortSignal.timeout(RECOGNIZE_TIMEOUT_MS));
    } catch (error) {
      throw new DomainError("unsupported_source", recognitionFailure(error));
    }
    if (!source) {
      throw new DomainError("unsupported_source", extractUrl(input) ? UNSUPPORTED_LINK : NO_LINK);
    }
    return source;
  }

  /** Call inside an immediate transaction so the check and the insert cannot interleave. */
  function assertCanQueue(conn: Conn, userId: string) {
    if (countActiveTranscriptions(conn, userId) >= limits.maxActiveJobsPerUser) {
      throw new DomainError(
        "limit_reached",
        `排队和转录中的视频最多 ${limits.maxActiveJobsPerUser} 个，请等前面的转完再提交`,
      );
    }
  }

  /** Whether the audio can be had again: fetched by the server, or the original or kept audio. */
  function canRefetch(video: VideoRow): boolean {
    return (
      SERVER_FETCHED.has(video.platform) ||
      storedAudio(db, paths, video.id, mediaRetentionMs(db), now()) !== null
    );
  }

  /**
   * Transcribing again: a lesson of a course keeps its place behind what was asked for singly, as
   * does a part handed over with all the others (`priority`).
   */
  function queueTranscription(
    video: VideoRow,
    priority = transcribePriority(video.platform),
  ): void {
    db.transaction(
      (tx) => {
        assertCanQueue(tx, video.userId);
        enqueueJob(
          tx,
          {
            videoId: video.id,
            userId: video.userId,
            kind: "transcribe",
            priority,
          },
          now(),
        );
      },
      { behavior: "immediate" },
    );
  }

  /** Nothing to read: transcribing failed and there is no earlier transcript either. */
  function failed(video: VideoRow): boolean {
    return summary(db, video).transcript.state === "failed";
  }

  /**
   * The latest transcription did not finish, whether or not an earlier transcript is still there
   * to read (`retryFailed`): an import from the video's page may then try again with what it
   * brings, as it always could after a failure.
   */
  function lastAttemptFailed(video: VideoRow): boolean {
    const { transcript } = summary(db, video);
    return (
      transcript.state === "failed" ||
      (transcript.state === "ready" && transcript.retryFailed !== undefined)
    );
  }

  /**
   * An already-known source: returned as is, re-queued first if there is nothing to read. A video
   * with a transcript is not transcribed again just because its link came by once more (as
   * DeepTutor does when asked about it): only 「重新转录」 does that.
   */
  function reuse(video: VideoRow): CreateVideoResponse {
    if (failed(video) && canRefetch(video)) queueTranscription(video);
    return { video: summary(db, video), reused: true };
  }

  function newVideo(
    userId: string,
    fields: Pick<VideoRow, "platform" | "sourceUrl" | "sourceKey" | "title"> &
      Partial<Pick<VideoRow, "durationMs" | "language" | "coverSource">>,
    id = newId(),
    atMs = now(),
  ): typeof videos.$inferInsert {
    const at = new Date(atMs);
    return { id, userId, ...fields, createdAt: at, updatedAt: at };
  }

  /**
   * A lesson handed over with the course it is from (`SeriesInput`) goes into that course's
   * series, also when it was there already (handed over again: its place may have changed, or
   * it predates series). A course of another platform than the lesson's own is ignored.
   */
  function placeLesson(conn: Conn, video: VideoRow, input: SeriesInput | undefined): void {
    if (!input) return;
    const platform = input.key.slice(0, input.key.indexOf(":"));
    if (platform !== video.platform || (platform !== "xiaoe" && platform !== "xuecheng")) return;
    placeInSeries(conn, {
      userId: video.userId,
      platform,
      key: input.key,
      title: input.title,
      total: input.total,
      url: input.url,
      videoId: video.id,
      index: input.index,
      at: now(),
    });
  }

  /** A Bilibili video's parts as a series: `bilibili:<id lowercase>`, its first part's page. */
  type PartsSeries = { key: string; title: string; total: number; url: string };

  function placePart(conn: Conn, video: VideoRow, series: PartsSeries | null, p: number): void {
    if (!series) return;
    placeInSeries(conn, {
      userId: video.userId,
      platform: "bilibili",
      ...series,
      videoId: video.id,
      index: p,
      at: now(),
    });
  }

  /**
   * A part of a Bilibili video that came in on its own (its subtitles from the extension) finds
   * its series afterwards: Bilibili is asked for the video's parts once, and nothing happens when
   * it does not answer.
   */
  function placeLater(video: VideoRow, source: RecognizedSource): void {
    const p = /:p(\d+)$/.exec(source.sourceKey)?.[1];
    if (source.platform !== "bilibili" || !p) return;
    const pending = (async () => {
      const listed = await platforms.bilibiliParts(source, AbortSignal.timeout(PARTS_TIMEOUT_MS));
      if (listed.parts.length < 2) return;
      const first = new URL(source.canonicalUrl);
      first.search = "";
      placePart(
        db,
        video,
        {
          key: source.sourceKey.replace(/:p\d+$/, ""),
          title: partTitle(listed.title, ""),
          total: listed.parts.length,
          url: first.toString(),
        },
        Number(p),
      );
    })().catch(() => {});
    placing.add(pending);
    pending.finally(() => placing.delete(pending));
  }

  /**
   * `known` is what the page the link came from says about the video (the extension's `link`
   * import); it is used until the worker fetches the media and finds out for itself.
   */
  async function submitUrl(
    userId: string,
    url: string,
    known: { title?: string; durationMs?: number; series?: SeriesInput } = {},
  ): Promise<CreateVideoResponse> {
    const source = await recognize(url);
    return locks.run(`${userId}:${source.sourceKey}`, async () => {
      const existing = findVideoBySource(db, userId, source.sourceKey);
      if (existing) {
        placeLesson(db, existing, known.series);
        return reuse(existing);
      }
      if (!SERVER_FETCHED.has(source.platform)) {
        throw new DomainError("unsupported_source", EXTENSION_ONLY);
      }
      const video = addFetched(
        userId,
        source,
        {
          title:
            known.title ??
            (source.platform === "xuecheng" ? XUECHENG_PLACEHOLDER : source.canonicalUrl),
          durationMs: known.durationMs ?? null,
        },
        undefined,
        undefined,
        (tx, row) => placeLesson(tx, row, known.series),
      );
      return { video: summary(db, video), reused: false };
    });
  }

  /**
   * A new video for a source the server fetches, queued to be transcribed. Call holding the
   * source's lock, having found no video for it.
   */
  function addFetched(
    userId: string,
    source: RecognizedSource,
    known: { title: string; durationMs: number | null },
    priority = transcribePriority(source.platform),
    atMs = now(),
    place?: (tx: Conn, row: VideoRow) => void,
  ): VideoRow {
    return db.transaction(
      (tx) => {
        assertCanQueue(tx, userId);
        const row = insertVideo(
          tx,
          newVideo(
            userId,
            {
              platform: source.platform,
              sourceUrl: source.canonicalUrl,
              sourceKey: source.sourceKey,
              title: known.title,
              durationMs: known.durationMs,
            },
            undefined,
            atMs,
          ),
        );
        enqueueJob(tx, { videoId: row.id, userId, kind: "transcribe", priority }, atMs);
        place?.(tx, row);
        return row;
      },
      { behavior: "immediate" },
    );
  }

  type ListedPart = Omit<BilibiliPart, "video"> & { source: RecognizedSource };

  /**
   * The Bilibili video a link names, as Bilibili lists its parts, each with the source it is
   * known by: the address of that part, recognised like any link (`?p=N`), so a part handed over
   * here and the same part pasted on its own are one video. `named` is the part the link is to.
   */
  async function listParts(pageUrl: string): Promise<{
    title: string;
    tag: string | null;
    parts: ListedPart[];
    named: string;
    series: PartsSeries | null;
  }> {
    const source = await recognize(pageUrl);
    if (source.platform !== "bilibili") {
      throw new DomainError("unsupported_source", "这不是 B 站视频的链接");
    }
    let listed: Awaited<ReturnType<Platforms["bilibiliParts"]>>;
    try {
      listed = await platforms.bilibiliParts(source, AbortSignal.timeout(PARTS_TIMEOUT_MS));
    } catch (error) {
      throw new DomainError("unsupported_source", partsFailure(error));
    }
    const several = listed.parts.length > 1;
    const parts: ListedPart[] = [];
    for (const part of listed.parts.slice(0, MAX_PARTS)) {
      const address = new URL(source.canonicalUrl);
      address.search = "";
      if (part.p > 1) address.searchParams.set("p", String(part.p));
      const own = await platforms.recognize(
        address.toString(),
        AbortSignal.timeout(RECOGNIZE_TIMEOUT_MS),
      );
      if (!own) throw new DomainError("unsupported_source", "无法识别这个视频的分 P 地址");
      parts.push({
        p: part.p,
        title: partTitle(listed.title, several ? part.name : ""),
        durationMs: part.durationMs,
        pageUrl: own.canonicalUrl,
        source: own,
      });
    }
    const title = partTitle(listed.title, "");
    const first = parts[0];
    return {
      title,
      tag: several ? seriesTag(listed.title) : null,
      parts,
      named: source.sourceKey,
      series:
        several && first
          ? {
              key: source.sourceKey.replace(/:p\d+$/, ""),
              title,
              total: listed.parts.length,
              url: first.pageUrl,
            }
          : null,
    };
  }

  /** The listed parts with the person's video for each, as they stand now. */
  function withVideos(
    userId: string,
    listed: {
      title: string;
      tag: string | null;
      parts: ListedPart[];
      series: PartsSeries | null;
    },
  ): BilibiliParts {
    // The person's parts are put in the video's series as they are found: one added on its own,
    // or before series existed, is then one of them like the rest.
    listed.parts.forEach((part) => {
      const row = findVideoBySource(db, userId, part.source.sourceKey);
      if (row) placePart(db, row, listed.series, part.p);
    });
    const rows = listed.parts.map((part) => findVideoBySource(db, userId, part.source.sourceKey));
    const found = summaries(
      db,
      userId,
      rows.filter((row): row is VideoRow => row !== undefined),
    );
    const byId = new Map(found.map((video) => [video.id, video]));
    return {
      title: listed.title,
      tag: listed.tag,
      parts: listed.parts.map(({ source: _source, ...part }, index) => ({
        ...part,
        video: byId.get(rows[index]?.id ?? "") ?? null,
      })),
    };
  }

  /**
   * Every part of a Bilibili video handed over (`BilibiliPartsImport`): the part the link names
   * first, into the person's queue as anything asked for singly; then the others in order, which
   * wait behind it and behind what the person asks for meanwhile, as a course's lessons do.
   */
  async function importParts(userId: string, pageUrl: string): Promise<BilibiliPartsImport> {
    const listed = await listParts(pageUrl);
    // Parts added together are added in their order, a millisecond apart, so that the library's
    // 「最早添加」 and 「最近添加」 list them 1→N and N→1 whichever went into the queue first.
    const addedAt = now();
    let queued = 0;
    let existing = 0;
    let limitReached = false;
    // The part the link names first, so that a full queue still takes it; then the rest in order.
    const isNamed = (part: ListedPart) => part.source.sourceKey === listed.named;
    const ordered = [...listed.parts.filter(isNamed), ...listed.parts.filter((p) => !isNamed(p))];
    for (const part of ordered) {
      const { source } = part;
      const priority = source.sourceKey === listed.named ? transcribePriority(source.platform) : 1;
      const outcome = await locks.run(`${userId}:${source.sourceKey}`, async () => {
        const row = findVideoBySource(db, userId, source.sourceKey);
        const again = row !== undefined && failed(row) && canRefetch(row);
        if (row && !again) return "existing";
        // The queue is full: what is already there is still told apart from what is not.
        if (limitReached) return "skipped";
        try {
          if (row) queueTranscription(row, priority);
          else
            addFetched(
              userId,
              source,
              { title: part.title, durationMs: part.durationMs },
              priority,
              addedAt + listed.parts.indexOf(part),
              (tx, added) => placePart(tx, added, listed.series, part.p),
            );
          return "queued";
        } catch (error) {
          if (!(error instanceof DomainError) || error.code !== "limit_reached") throw error;
          limitReached = true;
          return "skipped";
        }
      });
      if (outcome === "queued") queued++;
      if (outcome === "existing") existing++;
    }
    return { ...withVideos(userId, listed), queued, existing, limitReached };
  }

  function submitUpload(userId: string, uploadId: string, title?: string): CreateVideoResponse {
    const upload = findUpload(db, userId, uploadId);
    if (!upload || upload.expiresAt.getTime() < now()) {
      throw new DomainError("not_found", "上传不存在或已过期");
    }
    if (upload.receivedBytes !== upload.sizeBytes) {
      throw new DomainError("conflict", "文件还没有上传完");
    }
    const id = newId();
    const video = db.transaction(
      (tx) => {
        assertCanQueue(tx, userId);
        const dir = join(paths.sources, id);
        mkdirSync(dir, { recursive: true });
        renameSync(upload.path, join(dir, upload.filename));
        const row = insertVideo(
          tx,
          newVideo(
            userId,
            {
              platform: "upload",
              sourceUrl: null,
              sourceKey: null,
              title: title ?? titleFromFilename(upload.filename),
            },
            id,
          ),
        );
        enqueueJob(tx, { videoId: id, userId, kind: "transcribe" }, now());
        deleteUpload(tx, upload.id);
        return row;
      },
      { behavior: "immediate" },
    );
    return { video: summary(db, video), reused: false };
  }

  /**
   * Answers as soon as the video exists, in "fetching": its transcribe job is created already
   * claimed by this process, which downloads the audio afterwards (`import-downloads.ts`) and
   * then passes the job on to the queue, or fails it with the reason.
   */
  async function importMedia(
    userId: string,
    request: Extract<ImportRequest, { kind: "media" }>,
  ): Promise<CreateVideoResponse> {
    const source = await recognize(request.pageUrl);
    if (source.platform !== "douyin" && source.platform !== "xiaoe") {
      throw new DomainError("unsupported_source", "只有抖音和小鹅通页面可以这样导入音频");
    }
    if (request.durationMs !== undefined && request.durationMs > limits.maxDurationMs) {
      throw new DomainError("payload_too_large", "视频超过了时长上限");
    }
    return locks.run(`${userId}:${source.sourceKey}`, async () => {
      const existing = findVideoBySource(db, userId, source.sourceKey);
      // Already there and its latest transcription did not fail: done, being transcribed, or this
      // very import asked twice.
      if (existing && !lastAttemptFailed(existing)) {
        placeLesson(db, existing, request.series);
        return { video: summary(db, existing), reused: true };
      }
      const { video, jobId } = db.transaction(
        (tx) => {
          assertCanQueue(tx, userId);
          const row =
            existing ??
            insertVideo(
              tx,
              newVideo(userId, {
                platform: source.platform,
                sourceUrl: source.canonicalUrl,
                sourceKey: source.sourceKey,
                title: request.title,
                durationMs: request.durationMs ?? null,
                coverSource: request.coverUrl ?? null,
              }),
            );
          if (existing && request.coverUrl && existing.coverAt === null) {
            updateVideo(tx, row.id, { coverSource: request.coverUrl });
          }
          placeLesson(tx, row, request.series);
          const job = { videoId: row.id, userId, kind: "transcribe" as const };
          const held = enqueueClaimedJob(tx, job, downloads.owner, downloads.leaseMs, now());
          return { video: row, jobId: held };
        },
        { behavior: "immediate" },
      );
      downloads.start({
        jobId,
        videoId: video.id,
        source,
        mediaUrls: [request.mediaUrl, ...(request.backupMediaUrls ?? [])],
      });
      return { video: summary(db, video), reused: existing !== undefined };
    });
  }

  async function importSubtitles(
    userId: string,
    request: Extract<ImportRequest, { kind: "subtitles" }>,
  ): Promise<CreateVideoResponse> {
    const source = await recognize(request.pageUrl);
    if (source.platform !== "youtube" && source.platform !== "bilibili") {
      throw new DomainError("unsupported_source", "只有 YouTube 和 B 站页面可以导入字幕");
    }
    const segments = normalizeSegments(request.segments);
    if (segments.length === 0) throw new DomainError("validation_failed", "字幕是空的");
    const transcript = {
      origin: "platform_subtitles" as const,
      engine: null,
      language: request.language,
      segments,
    };
    const cover = request.coverUrl ?? youtubeThumbnail(source.canonicalUrl);
    return locks.run(`${userId}:${source.sourceKey}`, async () => {
      const existing = findVideoBySource(db, userId, source.sourceKey);
      if (existing && !lastAttemptFailed(existing))
        return { video: summary(db, existing), reused: true };
      const video = db.transaction(
        (tx) => {
          const row =
            existing ??
            insertVideo(
              tx,
              newVideo(userId, {
                platform: source.platform,
                sourceUrl: source.canonicalUrl,
                sourceKey: source.sourceKey,
                title: request.title,
                language: request.language,
                durationMs: request.durationMs ?? segments.at(-1)?.endMs ?? null,
                coverSource: cover,
              }),
            );
          if (existing && cover && existing.coverAt === null) {
            updateVideo(tx, row.id, { coverSource: cover });
          }
          recordTranscript(tx, row, transcript, now());
          return row;
        },
        { behavior: "immediate" },
      );
      if (video.seriesId === null) placeLater(video, source);
      return { video: summary(db, video), reused: existing !== undefined };
    });
  }

  type Listing = {
    sort: LibrarySort;
    fingerprint: string;
    after: (OrderKey & { legacy: boolean }) | null;
    all: VideoSummary[];
    matches: (video: VideoSummary) => boolean;
  };

  /**
   * What a list asks for: its order, the place its cursor points after (`validation_failed` when
   * the cursor is not one of this list's), and which of the person's videos it shows. A cursor
   * belongs to the person, the filters and the order it was made in, and to one of the two
   * lists: videos (`listVideos`) or library items (`listLibraryItems`).
   */
  function listing(
    userId: string,
    query: Parameters<Library["listVideos"]>[1],
    kind: "videos" | "items",
  ): Listing {
    const sort = query.sort ?? "newest";
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          userId,
          query.category ?? null,
          query.platform ?? null,
          query.transcriptState ?? null,
          query.dateField ?? "added",
          query.after ?? null,
          query.before ?? null,
          ...(kind === "items" ? ["items"] : []),
        ]),
      )
      .digest("base64url");
    const legacy =
      kind === "videos" &&
      !query.category &&
      !query.platform &&
      !query.transcriptState &&
      !query.after &&
      !query.before &&
      (!query.dateField || query.dateField === "added");
    const after =
      query.cursor === undefined
        ? null
        : decodeOrderCursor(query.cursor, sort, fingerprint, legacy);
    if (query.after && query.before && Date.parse(query.after) >= Date.parse(query.before))
      throw new DomainError("validation_failed");
    if (query.cursor !== undefined && !after) {
      throw new DomainError("validation_failed", "cursor 无效");
    }
    if (after?.legacy && !findVideo(db, userId, after.id))
      throw new DomainError("validation_failed");
    const matches = (video: VideoSummary) => {
      const date = query.dateField === "transcribed" ? video.transcribedAt : video.createdAt;
      return (
        inCategory(video, query.category) &&
        (!isTagCategory(query.category) || video.series == null) &&
        (!query.platform || video.platform === query.platform) &&
        (!query.transcriptState || video.transcript.state === query.transcriptState) &&
        (sort !== "recent_transcript" || video.transcribedAt != null) &&
        (!query.after || (date != null && Date.parse(date) >= Date.parse(query.after))) &&
        (!query.before || (date != null && Date.parse(date) < Date.parse(query.before)))
      );
    };
    return { sort, fingerprint, after, all: everything(userId), matches };
  }

  function ownedSeries(userId: string, id: string): SeriesRow {
    const row = findSeries(db, userId, id);
    if (!row) throw new DomainError("not_found", "合集不存在");
    return row;
  }

  /**
   * The overview as it stands. A rewrite asked for right away (`requestSeriesOverviewNow`) shows
   * as waiting until the worker takes it, even over an overview that is up to date.
   */
  function overviewOf(row: SeriesRow, revisions: Record<string, number>): SeriesOverview {
    const llm = hasLlm(db, row.userId);
    const overview = seriesOverviewOf(row, revisions, llm, describeOverviewError);
    const now = overviewWantedNow(row) && llm && Object.keys(revisions).length > 0;
    return now && (overview.state === "ready" || overview.state === "failed")
      ? { ...overview, state: "waiting", error: null }
      : overview;
  }

  return {
    async settled() {
      await Promise.all([...placing]);
    },

    async listVideos(userId, query) {
      const { sort, fingerprint, after, all, matches } = listing(userId, query, "videos");
      const listed = all
        .filter(matches)
        .map((video) => ({ item: video, key: orderKey(video, sort) }))
        .sort((a, b) => compareOrder(a.key, b.key, sort));
      return pageOf(listed, after, sort, query.limit, fingerprint);
    },

    async listLibraryItems(userId, query) {
      const { sort, fingerprint, after, all, matches } = listing(userId, query, "items");
      const shown = all.filter(matches);
      const entries: { item: LibraryItem; key: OrderKey }[] = [];
      // Under 处理中 and 失败 the very videos to look at are listed, each on its own.
      const fold = query.category !== "active" && query.category !== "failed";
      const rows = fold
        ? new Map(listSeriesRows(db, userId).map((row) => [row.id, row]))
        : new Map<string, SeriesRow>();
      const partsOf = new Map<string, VideoSummary[]>();
      for (const video of all) {
        const id = video.series?.id;
        if (id && rows.has(id)) partsOf.set(id, [...(partsOf.get(id) ?? []), video]);
      }
      const folded = new Set<string>();
      for (const video of shown) {
        const row = video.series ? rows.get(video.series.id) : undefined;
        if (!row) {
          entries.push({ item: { kind: "video", video }, key: orderKey(video, sort) });
          continue;
        }
        if (folded.has(row.id)) continue;
        folded.add(row.id);
        const parts = partsOf.get(row.id) ?? [video];
        const series = seriesSummary(row, parts);
        entries.push({
          item: { kind: "series", series },
          key: seriesOrderKey(series, parts, sort),
        });
      }
      entries.sort((a, b) => compareOrder(a.key, b.key, sort));
      return pageOf(entries, after, sort, query.limit, fingerprint);
    },

    async getSeries(userId, id) {
      const row = ownedSeries(userId, id);
      const rows = seriesVideoRows(db, userId, row.id);
      const parts = summaries(db, userId, rows);
      const written = notesOf(
        db,
        rows.map((video) => video.id),
      );
      return {
        series: seriesSummary(row, parts),
        overview: overviewOf(row, revisionsOf(written)),
        parts: parts.map((video) => {
          const note = written.get(video.id);
          return {
            index: video.series?.index ?? 1,
            video,
            notes: note
              ? {
                  markdown: note.markdown,
                  revision: note.revision,
                  edited: note.edited,
                  stale:
                    video.transcriptRevision !== null &&
                    note.transcriptRevision !== video.transcriptRevision,
                }
              : null,
          };
        }),
      };
    },

    async regenerateSeriesOverview(userId, id) {
      const row = ownedSeries(userId, id);
      const revisions = notesRevisions(
        db,
        seriesVideoRows(db, userId, row.id).map((video) => video.id),
      );
      if (Object.keys(revisions).length === 0) {
        throw new DomainError("conflict", "还没有哪一节有笔记，写不了整套概览");
      }
      if (hasLlm(db, userId)) requestSeriesOverviewNow(db, row.id, now());
      return overviewOf(ownedSeries(userId, id), revisions);
    },

    async renameSeries(userId, id, title) {
      const row = renameSeries(db, userId, id, title.trim(), now());
      if (!row) throw new DomainError("not_found", "合集不存在");
      return seriesSummary(row, summaries(db, userId, seriesVideoRows(db, userId, row.id)));
    },

    async libraryCategories(userId) {
      const all = everything(userId);
      // A series' parts share its hashtag (`第一节 #课名`); the series is their category already.
      const { tags } = countCategories(all.filter((video) => video.series == null));
      return { ...countCategories(all), tags };
    },

    async getVideo(userId, id) {
      const video = owned(userId, id);
      const keepMs = mediaRetentionMs(db);
      const media = keptMediaFile(db, video.id, keepMs, now());
      const available = media !== undefined && existsSync(join(paths.media, media.path));
      const expiry = media && available ? mediaExpiry(media, keepMs) : null;
      return detail(db, video, {
        media: { available, expiresAt: expiry?.toISOString() ?? null },
        transcribeAgain: canRefetch(video),
      });
    },

    async submit(userId, request) {
      return request.kind === "url"
        ? submitUrl(userId, request.url)
        : submitUpload(userId, request.uploadId, request.title);
    },

    async importFromExtension(userId, request) {
      switch (request.kind) {
        case "link":
          return submitUrl(userId, request.pageUrl, {
            title: request.title,
            durationMs: request.durationMs,
            series: request.series,
          });
        case "media":
          return importMedia(userId, request);
        case "subtitles":
          return importSubtitles(userId, request);
      }
    },

    async bilibiliParts(userId, pageUrl) {
      return withVideos(userId, await listParts(pageUrl));
    },

    importBilibiliParts: importParts,

    async lookup(userId, pageUrl) {
      let source: RecognizedSource | null;
      try {
        source = await platforms.recognize(pageUrl, AbortSignal.timeout(RECOGNIZE_TIMEOUT_MS));
      } catch {
        return null;
      }
      const video = source ? findVideoBySource(db, userId, source.sourceKey) : undefined;
      return video ? summary(db, video) : null;
    },

    async rename(userId, id, title) {
      const video = owned(userId, id);
      updateVideo(db, video.id, { title, titleEdited: true, updatedAt: new Date(now()) });
      return summary(db, owned(userId, id));
    },

    async remove(userId, id) {
      db.transaction(
        (tx) => {
          const video = findVideo(tx, userId, id);
          const hadNotes = video?.seriesId ? notesRevisions(tx, [id])[id] !== undefined : false;
          if (!deleteVideo(tx, userId, id)) throw new DomainError("not_found", "视频不存在");
          // The series goes with its last part; else its overview leaves this part out.
          if (video?.seriesId) leftSeries(tx, video.seriesId, hadNotes, now());
        },
        { behavior: "immediate" },
      );
      removeVideoFiles(paths, id);
    },

    async retry(userId, id) {
      const video = owned(userId, id);
      const state = summary(db, video).transcript.state;
      if (state !== "failed" && state !== "ready") {
        throw new DomainError("conflict", "转录还在进行，完成后才能重新转录");
      }
      if (!canRefetch(video)) throw new DomainError("conflict", noAudioReason(video.platform));
      queueTranscription(video);
      return summary(db, video);
    },

    async transcript(userId, id, query): Promise<TranscriptPage> {
      const video = owned(userId, id);
      const fromIdx = query.cursor === undefined ? 0 : Number(query.cursor);
      if (!Number.isSafeInteger(fromIdx) || fromIdx < 0) {
        throw new DomainError("validation_failed", "cursor 无效");
      }
      // The revision and its segments are read as of one moment: the worker may replace the
      // transcript between two reads, and an answer under a revision is kept by browsers for good.
      return db.transaction((tx) => {
        const transcript = findTranscript(tx, video.id);
        if (query.expectedRevision !== undefined && transcript?.revision !== query.expectedRevision)
          throw new DomainError("conflict");
        if (!transcript) {
          return { segments: [], totalSegments: 0, nextCursor: null, revision: null };
        }
        const rows = readSegments(tx, video.id, {
          fromIdx,
          fromMs: query.fromMs,
          toMs: query.toMs,
          limit: query.limit + 1,
        });
        const next = rows.length > query.limit ? rows[query.limit] : undefined;
        return {
          segments: rows.slice(0, query.limit),
          totalSegments: transcript.segmentCount,
          revision: transcript.revision,
          nextCursor: next ? String(next.index) : null,
        };
      });
    },

    async notes(userId, id) {
      const video = owned(userId, id);
      const row = findNotes(db, video.id);
      if (!row) throw new DomainError("not_found", "还没有笔记");
      return toNotes(row, findTranscript(db, video.id));
    },

    async editNotes(userId, id, request) {
      const video = owned(userId, id);
      if (!findNotes(db, video.id)) throw new DomainError("not_found", "还没有笔记");
      const row = editNotes(db, video.id, request.markdown, request.baseRevision, now());
      if (!row) throw new DomainError("conflict", "笔记已经有了新版本，请重新载入后再改");
      markSeriesOverviewWanted(db, [video.id], now());
      return toNotes(row, findTranscript(db, video.id));
    },

    async regenerateNotes(userId, id): Promise<VideoSummary> {
      const video = owned(userId, id);
      const current = summary(db, video);
      if (current.transcript.state !== "ready") {
        throw new DomainError("conflict", "转录还没有完成");
      }
      if (!hasLlm(db, userId)) throw new DomainError("conflict", "请先在设置里配置写笔记的模型");
      db.transaction(
        (tx) => {
          if (isActive(latestJobs(tx, [video.id], "notes").get(video.id))) return;
          enqueueJob(tx, { videoId: video.id, userId, kind: "notes" }, now());
        },
        { behavior: "immediate" },
      );
      return summary(db, video);
    },

    async search(userId, query, first = "lines") {
      if (query.videoId !== undefined) owned(userId, query.videoId);
      // A cursor belongs to one search in one order: handed to another it is refused. Across the
      // library the order became videos taking turns ("turns"): a cursor from before that would
      // continue somewhere else in it, so it is refused too.
      const order = query.videoId === undefined ? [first, "turns"] : [first];
      const scope = createHash("sha256")
        .update(JSON.stringify([userId, query.q, query.videoId ?? null, ...order]))
        .digest("base64url");
      let offset = 0;
      if (query.cursor !== undefined) {
        try {
          const raw = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8"));
          if (
            raw.scope !== scope ||
            !Number.isSafeInteger(raw.offset) ||
            raw.offset < 0 ||
            raw.offset > 1_000_000
          )
            throw new Error("cursor");
          offset = raw.offset;
        } catch {
          throw new DomainError("validation_failed");
        }
      }
      // The counts and the page are read as of one moment, whatever the worker stores meanwhile.
      const result = db.transaction((tx) =>
        searchPage(
          tx,
          userId,
          query.q,
          query.videoId,
          offset,
          query.limit,
          first === "titles" ? "titles_first" : "lines_first",
        ),
      );
      const hits: SearchHit[] = result.hits.map((hit) => ({
        videoId: hit.videoId,
        title: hit.title,
        platform: hit.platform,
        sourceUrl: hit.sourceUrl,
        coverUrl: coverPath(hit.videoId, hit.coverAt === null ? null : new Date(hit.coverAt)),
        match: hit.match,
        transcriptRevision: hit.transcriptRevision,
        startMs: hit.startMs,
        snippet: hit.match === "title" ? hit.snippet : snippet(hit.snippet, query.q),
      }));
      const places = seriesPlaces(db, userId, [...new Set(hits.map((hit) => hit.videoId))]);
      for (const hit of hits) hit.series = places.get(hit.videoId) ?? null;
      const next = offset + hits.length;
      return {
        hits,
        total: result.total,
        nextCursor:
          next < result.total
            ? Buffer.from(JSON.stringify({ scope, offset: next })).toString("base64url")
            : null,
        ...(result.videos ? { videos: result.videos } : {}),
      };
    },
  };
}

/** One page of a list in order, from the place `after` points after. */
function pageOf<T>(
  listed: { item: T; key: OrderKey }[],
  after: OrderKey | null,
  sort: LibrarySort,
  limit: number,
  fingerprint: string,
): { items: T[]; nextCursor: string | null; total: number } {
  const rest = after ? listed.filter(({ key }) => compareOrder(key, after, sort) > 0) : listed;
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(({ item }) => item),
    nextCursor: rest.length > limit && last ? encodeOrderCursor(last.key, sort, fingerprint) : null,
    total: listed.length,
  };
}

/** A hashtag category: series' parts are not counted or listed under one (their series is). */
function isTagCategory(category: string | undefined): boolean {
  return (
    category !== undefined &&
    category !== "active" &&
    category !== "failed" &&
    category !== "untagged"
  );
}

/** A series as one thing in the library, from its row and its parts (in any order). */
function seriesSummary(row: SeriesRow, parts: readonly VideoSummary[]): SeriesSummary {
  const ordered = [...parts].sort(
    (a, b) =>
      (a.series?.index ?? 0) - (b.series?.index ?? 0) ||
      Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
  const added = parts.map((video) => Date.parse(video.createdAt));
  const lengths = parts.flatMap((video) => (video.durationMs === null ? [] : [video.durationMs]));
  const state = (video: VideoSummary) => video.transcript.state;
  return {
    id: row.id,
    title: row.title,
    sourceTitle: row.sourceTitle === row.title ? null : row.sourceTitle,
    titleEdited: row.titleEdited,
    platform: row.platform,
    sourceUrl: row.sourceUrl,
    partsTotal: row.partsTotal,
    parts: {
      inLibrary: parts.length,
      ready: parts.filter((video) => state(video) === "ready").length,
      active: parts.filter((video) => ["queued", "fetching", "transcribing"].includes(state(video)))
        .length,
      failed: parts.filter((video) => state(video) === "failed").length,
    },
    durationMs: lengths.length === 0 ? null : lengths.reduce((sum, ms) => sum + ms, 0),
    coverUrl: ordered.find((video) => video.coverUrl !== null)?.coverUrl ?? null,
    createdAt: new Date(added.length ? Math.min(...added) : row.createdAt.getTime()).toISOString(),
    updatedAt: new Date(added.length ? Math.max(...added) : row.createdAt.getTime()).toISOString(),
  };
}

/**
 * A series' place in `sort`, as its parts sort: `newest` by its latest part, `oldest` by its
 * first, `longest` by its whole length, `recent_transcript` by its latest transcription.
 */
function seriesOrderKey(
  series: SeriesSummary,
  parts: readonly VideoSummary[],
  sort: LibrarySort,
): OrderKey {
  const created = Date.parse(sort === "oldest" ? series.createdAt : series.updatedAt);
  const transcribed = parts.flatMap((video) =>
    video.transcribedAt ? [Date.parse(video.transcribedAt)] : [],
  );
  return {
    primary:
      sort === "longest"
        ? (series.durationMs ?? -1)
        : sort === "recent_transcript"
          ? transcribed.length
            ? Math.max(...transcribed)
            : -1
          : created,
    created,
    id: series.id,
  };
}

function revisionsOf(written: ReadonlyMap<string, NotesRow>): Record<string, number> {
  return Object.fromEntries([...written].map(([id, row]) => [id, row.revision]));
}

/** A stored overview failure in words: the adapter's own where it gave some. */
function describeOverviewError(code: string, detail: string | null): string {
  const known = JobErrorCode.safeParse(code);
  return detail ?? describeJobError(known.success ? known.data : "internal");
}

/**
 * A list cursor: the order it was made in and the last item's place in it, so the next page
 * starts right after it even if videos were added or removed meanwhile.
 */
function encodeOrderCursor(key: OrderKey, sort: LibrarySort, fingerprint: string): string {
  return Buffer.from(
    JSON.stringify({ s: sort, p: key.primary, c: key.created, i: key.id, f: fingerprint }),
  ).toString("base64url");
}

/** The place a cursor points after, or null when it is malformed or from another order. */
function decodeOrderCursor(
  cursor: string,
  sort: LibrarySort,
  fingerprint: string,
  legacy: boolean,
): (OrderKey & { legacy: boolean }) | null {
  try {
    const raw: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const { s, p, c, i, f } = raw as Record<string, unknown>;
    if (f !== fingerprint && !(legacy && f === undefined)) return null;
    if (s !== sort || typeof i !== "string" || i === "" || i.length > 64) return null;
    if (!Number.isSafeInteger(p) || !Number.isSafeInteger(c)) return null;
    return { primary: p as number, created: c as number, id: i, legacy: f === undefined };
  } catch {
    return null;
  }
}
