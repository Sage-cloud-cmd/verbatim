import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { FetchedMedia, Progress, RecognizedSource } from "@verbatim/core";
import { JobFailure, partTitle } from "@verbatim/core";
import { abortFailure, HttpFailure } from "../failures";
import { prepareAudio, tooLong } from "../media/prepare";
import { type MediaTools, probeDurationMs } from "../media/tools";
import { download } from "../net/download";
import { type CallPolicy, callProvider, type Fetch, isRecord, parseJson } from "../net/http";
import { checkPublicUrl } from "../net/url-safety";
import { clipTitle } from "../title";

const API = "https://api.bilibili.com";
const REFERER = "https://www.bilibili.com/";

const API_POLICY: CallPolicy = {
  attempts: 2,
  delaysMs: [1_000],
  headersMs: 15_000,
  idleMs: 15_000,
  deadline: () => Date.now() + 30_000,
  maxBytes: 2 * 1024 * 1024,
};

/** `season` lists every episode of a work: a long-running series answers with well over 1 MB. */
const SEASON_POLICY: CallPolicy = { ...API_POLICY, maxBytes: 16 * 1024 * 1024 };

const VIEW_ERRORS: Record<number, string> = {
  [-404]: "视频不存在或已被删除",
  [-403]: "没有权限访问该视频",
  62002: "视频不可见",
  62004: "视频正在审核中",
  62012: "视频仅 UP 主自己可见",
};

/** Enough to call Bilibili's API (`findCover` needs no more). */
export type BilibiliHttp = { fetch: Fetch; userAgent: string };

export type BilibiliContext = BilibiliHttp & {
  tools: MediaTools;
  maxDurationMs: number;
  maxDownloadBytes: number;
};

/**
 * Guest `buvid3`/`buvid4` cookies from `/x/frontend/finger/spi`: some endpoints refuse requests
 * without them. Kept for the life of the process once obtained; never logged.
 */
export class GuestCookie {
  private value: string | null = null;

  async get(ctx: BilibiliHttp, signal: AbortSignal): Promise<string> {
    if (this.value !== null) return this.value;
    try {
      const payload = await request(ctx, "/x/frontend/finger/spi", "", signal);
      const data = isRecord(payload.data) ? payload.data : {};
      if (typeof data.b_3 === "string" && data.b_3 !== "") {
        const b4 = typeof data.b_4 === "string" ? data.b_4 : "";
        this.value = `buvid3=${data.b_3}; buvid4=${b4}`;
        return this.value;
      }
    } catch {
      if (signal.aborted) throw abortFailure(signal);
    }
    return ""; // Not fatal: most endpoints answer without it. Try again next time.
  }
}

function headers(ctx: BilibiliHttp, cookie: string): Record<string, string> {
  const result: Record<string, string> = { "User-Agent": ctx.userAgent, Referer: REFERER };
  if (cookie !== "") result.Cookie = cookie;
  return result;
}

async function request(
  ctx: BilibiliHttp,
  path: string,
  cookie: string,
  signal: AbortSignal,
  policy: CallPolicy = API_POLICY,
): Promise<Record<string, unknown>> {
  try {
    const body = await callProvider({
      fetch: ctx.fetch,
      url: `${API}${path}`,
      init: { headers: headers(ctx, cookie) },
      policy,
      signal,
      secret: "",
    });
    const payload = parseJson(body);
    if (!isRecord(payload)) throw new JobFailure("download_failed", "B 站接口返回了无法识别的内容");
    return payload;
  } catch (error) {
    if (!(error instanceof HttpFailure)) throw error;
    const problem = error.problem;
    if (problem.kind === "status" && problem.status === 404) {
      throw new JobFailure("source_unavailable", "视频不存在或已被删除");
    }
    if (problem.kind === "status" && problem.status === 412) {
      throw new JobFailure("download_failed", "B 站暂时拒绝了请求（HTTP 412），请稍后重试");
    }
    throw new JobFailure("download_failed", "B 站接口访问失败，请稍后重试");
  }
}

function apiCode(payload: Record<string, unknown>): number {
  return typeof payload.code === "number" ? payload.code : Number.NaN;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

type Part = {
  aid: number;
  cid: number;
  /** Set for a bangumi episode, whose audio comes from the episode's own request. */
  epId: number | null;
  title: string;
  durationMs: number;
  coverUrl: string | null;
  /** The video's parts as a series, when it has several (`FetchedMedia.series`). */
  series: FetchedMedia["series"];
};

/**
 * The video's cover from `view`'s `pic`: Bilibili writes it as `http://`, `//` or `https://` on
 * its image host. Kept only as https on `*.hdslb.com`, without credentials or port; else none.
 */
export function bilibiliCover(pic: unknown): string | null {
  if (typeof pic !== "string") return null;
  const raw = pic.trim().replace(/^(?:https?:)?\/\//i, "https://");
  try {
    const url = new URL(raw);
    const ok =
      url.protocol === "https:" &&
      url.hostname.endsWith(".hdslb.com") &&
      url.username === "" &&
      url.password === "" &&
      url.port === "";
    return ok ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The video's info from `view`; `source_unavailable` when Bilibili says it is gone or hidden. */
async function videoInfo(
  ctx: BilibiliHttp,
  id: string,
  cookie: string,
  signal: AbortSignal,
): Promise<Record<string, unknown> & { aid: number }> {
  const query = id.startsWith("BV") ? `bvid=${id}` : `aid=${id.slice(2)}`;
  const payload = await request(ctx, `/x/web-interface/view?${query}`, cookie, signal);
  const code = apiCode(payload);
  if (code !== 0) {
    throw new JobFailure("source_unavailable", VIEW_ERRORS[code] ?? `B 站返回错误（${code}）`);
  }
  const data = isRecord(payload.data) ? payload.data : null;
  if (data === null || typeof data.aid !== "number") {
    throw new JobFailure("download_failed", "B 站视频信息无法识别");
  }
  return { ...data, aid: data.aid };
}

function videoTitle(data: Record<string, unknown>): string {
  return text(data.title) || "B 站视频";
}

/** Seconds as Bilibili gives them, in milliseconds; null when there are none. */
function durationOf(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : null;
}

/**
 * Reads the video and the requested part. A part of a multi-part video is called by core's
 * `partTitle` (`分 P 名 #系列标签`), so all its parts share a category.
 */
async function view(
  ctx: BilibiliHttp,
  id: string,
  page: number,
  cookie: string,
  signal: AbortSignal,
): Promise<Part> {
  const data = await videoInfo(ctx, id, cookie, signal);
  const pages = Array.isArray(data.pages) ? data.pages.filter(isRecord) : [];
  const title = videoTitle(data);
  let part: Record<string, unknown>;
  if (pages.length === 0) part = { cid: data.cid, part: null, duration: data.duration };
  else if (page <= pages.length) part = pages[page - 1] ?? {};
  else throw new JobFailure("source_unavailable", `该视频没有第 ${page} P`);
  if (typeof part.cid !== "number") throw new JobFailure("download_failed", "B 站视频信息无法识别");
  const partName = typeof part.part === "string" ? part.part.trim() : "";
  const seconds = Number(part.duration ?? data.duration ?? 0);
  return {
    aid: data.aid,
    cid: part.cid,
    epId: null,
    title: clipTitle(pages.length > 1 ? partTitle(title, partName) : title),
    durationMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0,
    coverUrl: bilibiliCover(data.pic),
    series:
      pages.length > 1
        ? {
            key: `bilibili:${id.toLowerCase()}`,
            title: partTitle(title, ""),
            index: page,
            total: pages.length,
            url: `https://www.bilibili.com/video/${id}`,
          }
        : null,
  };
}

/**
 * A video's title and its parts (分 P) in order, from the same `view` request its audio starts
 * with. Only a `/video/…` link has parts: a bangumi link is refused, whatever the work is.
 */
export async function bilibiliParts(
  ctx: BilibiliHttp,
  cookies: GuestCookie,
  source: RecognizedSource,
  signal: AbortSignal,
): Promise<{ title: string; parts: { p: number; name: string; durationMs: number | null }[] }> {
  const target = source.platform === "bilibili" ? parseCanonical(source.canonicalUrl) : null;
  if (target?.kind !== "video") {
    throw new JobFailure(
      "source_unsupported",
      "只有 B 站普通视频（/video/BV…）有分 P；番剧请打开要转的那一集，再复制它的链接",
    );
  }
  const cookie = await cookies.get(ctx, signal);
  const data = await videoInfo(ctx, target.id, cookie, signal);
  const pages = records(data.pages);
  const parts =
    pages.length === 0
      ? [{ p: 1, name: "", durationMs: durationOf(data.duration) }]
      : pages.map((page, index) => ({
          p: index + 1,
          name: text(page.part),
          durationMs: durationOf(
            pages.length === 1 ? (page.duration ?? data.duration) : page.duration,
          ),
        }));
  return { title: videoTitle(data), parts };
}

/**
 * The episode a bangumi link names, from its work's list: the main episodes, then trailers and
 * extras. A link to a whole work stands for its episode only when there is just one, as for a
 * film; which of several the person meant, nobody can tell. Titles become "作品名 · 第 N 话 …".
 */
async function episode(
  ctx: BilibiliHttp,
  target: { kind: "episode" | "season"; id: number },
  cookie: string,
  signal: AbortSignal,
): Promise<Part> {
  const query = target.kind === "episode" ? `ep_id=${target.id}` : `season_id=${target.id}`;
  const path = `/pgc/view/web/season?${query}`;
  const payload = await request(ctx, path, cookie, signal, SEASON_POLICY);
  const code = apiCode(payload);
  if (code !== 0) {
    const detail = code === -404 ? "B 站上找不到这部作品，可能已下架" : `B 站返回错误（${code}）`;
    throw new JobFailure("source_unavailable", detail);
  }
  const work = isRecord(payload.result) ? payload.result : {};
  const main = records(work.episodes);
  if (target.kind === "season" && main.length > 1) {
    throw new JobFailure(
      "source_unsupported",
      `这个链接是整部作品（共 ${main.length} 集），请打开要转的那一集，再复制它的链接`,
    );
  }
  const extras = records(work.section).flatMap((section) => records(section.episodes));
  const found =
    target.kind === "season"
      ? main[0]
      : [...main, ...extras].find((item) => (item.ep_id ?? item.id) === target.id);
  if (!found) throw new JobFailure("source_unavailable", "B 站上找不到这一集，可能已下架");
  const epId = found.ep_id ?? found.id;
  if (typeof found.aid !== "number" || typeof found.cid !== "number" || typeof epId !== "number") {
    throw new JobFailure("download_failed", "B 站视频信息无法识别");
  }
  const names = [
    text(work.season_title) || text(work.title),
    text(found.show_title) || text(found.long_title),
  ];
  return {
    aid: found.aid,
    cid: found.cid,
    epId,
    title: clipTitle(names.filter((name) => name !== "").join(" · ") || "B 站视频"),
    durationMs: typeof found.duration === "number" ? Math.round(found.duration) : 0,
    coverUrl: bilibiliCover(found.cover),
    series: null,
  };
}

async function audioUrls(
  ctx: BilibiliHttp,
  part: Part,
  cookie: string,
  signal: AbortSignal,
): Promise<string[]> {
  const path = `/x/player/playurl?avid=${part.aid}&cid=${part.cid}&fnval=16`;
  const payload = await request(ctx, path, cookie, signal);
  const code = apiCode(payload);
  if (code !== 0) throw new JobFailure("source_unavailable", `B 站音频流获取失败（${code}）`);
  const data = isRecord(payload.data) ? payload.data : {};
  return cheapestAudio(data.dash);
}

/**
 * A bangumi episode's audio, from the request its own page makes. Bilibili says so when it will
 * not play the whole episode to a visitor who is not logged in: it refuses (region, members
 * only), or marks what it hands over as a preview, which is never taken for the episode.
 */
async function episodeAudioUrls(
  ctx: BilibiliHttp,
  epId: number,
  cookie: string,
  signal: AbortSignal,
): Promise<string[]> {
  const path = `/pgc/player/web/v2/playurl?ep_id=${epId}&fnval=16`;
  const payload = await request(ctx, path, cookie, signal);
  const code = apiCode(payload);
  if (code === -10403) {
    throw new JobFailure(
      "source_unavailable",
      "B 站不让服务器播放这一集（地区限制或大会员专享），无法转录",
    );
  }
  if (code !== 0) throw new JobFailure("source_unavailable", `B 站音频流获取失败（${code}）`);
  const result = isRecord(payload.result) ? payload.result : {};
  const info = isRecord(result.video_info) ? result.video_info : {};
  if (info.is_preview === 1) {
    throw new JobFailure(
      "source_unavailable",
      "这一集需要大会员或付费，服务器不登录只能试看，无法转录",
    );
  }
  return cheapestAudio(info.dash);
}

/** The lowest-bitrate DASH audio stream: its main address first, then the backups. */
function cheapestAudio(value: unknown): string[] {
  const dash = isRecord(value) ? value : {};
  const streams = records(dash.audio);
  const bandwidth = (s: Record<string, unknown>) =>
    typeof s.bandwidth === "number" ? s.bandwidth : Number.POSITIVE_INFINITY;
  const stream = streams.sort((a, b) => bandwidth(a) - bandwidth(b))[0];
  if (!stream) {
    throw new JobFailure("source_unavailable", "该视频没有可用的音频流（可能是付费或地区限制）");
  }
  const backups = stream.backupUrl ?? stream.backup_url;
  return [stream.baseUrl ?? stream.base_url, ...(Array.isArray(backups) ? backups : [])].filter(
    (url): url is string => typeof url === "string" && url !== "",
  );
}

/** What a canonical link names: one part of a video, a bangumi episode, or a whole work. */
type Target =
  | { kind: "video"; id: string; page: number }
  | { kind: "episode" | "season"; id: number };

function parseCanonical(canonicalUrl: string): Target {
  let url: URL | null = null;
  try {
    url = new URL(canonicalUrl);
  } catch {}
  const id = url && /^\/video\/(BV[0-9A-Za-z]{10}|av[0-9]+)$/.exec(url.pathname)?.[1];
  if (url && id) {
    return { kind: "video", id, page: Math.max(1, Number(url.searchParams.get("p") ?? "1") || 1) };
  }
  const show = url && /^\/bangumi\/play\/(ep|ss)([1-9][0-9]{0,14})$/.exec(url.pathname);
  if (show?.[2]) return { kind: show[1] === "ep" ? "episode" : "season", id: Number(show[2]) };
  throw new JobFailure("source_unsupported", "无法识别的 B 站视频地址");
}

/**
 * The cover of the video (`pic`, the same for every part) or bangumi episode a stored canonical
 * link names. Null when the link is not one or Bilibili says the video is gone; other failures
 * throw, so the caller can try again later.
 */
export async function findBilibiliCover(
  ctx: BilibiliHttp,
  cookies: GuestCookie,
  canonicalUrl: string,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const target = parseCanonical(canonicalUrl);
    const cookie = await cookies.get(ctx, signal);
    if (target.kind !== "video") return (await episode(ctx, target, cookie, signal)).coverUrl;
    return bilibiliCover((await videoInfo(ctx, target.id, cookie, signal)).pic);
  } catch (error) {
    const gone =
      error instanceof JobFailure &&
      (error.code === "source_unavailable" || error.code === "source_unsupported");
    if (gone) return null;
    throw error;
  }
}

/**
 * Bilibili audio without login: metadata, then the cheapest DASH audio stream, for a video or a
 * bangumi episode alike. Mirrors sometimes answer 200 with junk, so every download is checked
 * with ffprobe before it is accepted.
 */
export async function fetchBilibili(
  ctx: BilibiliContext,
  cookies: GuestCookie,
  source: RecognizedSource,
  workDir: string,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<FetchedMedia> {
  const target = parseCanonical(source.canonicalUrl);
  const cookie = await cookies.get(ctx, signal);
  const part =
    target.kind === "video"
      ? await view(ctx, target.id, target.page, cookie, signal)
      : await episode(ctx, target, cookie, signal);
  if (part.durationMs > ctx.maxDurationMs) throw tooLong(ctx.maxDurationMs);
  const urls =
    part.epId === null
      ? await audioUrls(ctx, part, cookie, signal)
      : await episodeAudioUrls(ctx, part.epId, cookie, signal);
  const dest = join(workDir, "bilibili-audio.m4a");
  let lastFailure = new JobFailure("download_failed", "B 站音频下载失败，请稍后重试");
  for (const raw of urls) {
    const checked = checkPublicUrl(raw, { allowPort: true });
    if (!checked.ok) continue;
    try {
      await download({
        fetch: ctx.fetch,
        url: checked.url,
        headers: { ...headers(ctx, cookie), "Accept-Encoding": "identity" },
        followRedirect: (target) => {
          const hop = checkPublicUrl(target, { allowPort: true });
          if (!hop.ok) throw new JobFailure("download_failed", "B 站音频跳转到了不允许的地址");
          return hop.url;
        },
        maxBytes: ctx.maxDownloadBytes,
        acceptContentType: (type) =>
          type.startsWith("audio/") || type.startsWith("video/") || type.endsWith("octet-stream"),
        onStatus: (status) =>
          new JobFailure("download_failed", `B 站音频下载失败（HTTP ${status}）`),
        dest,
        label: "B 站音频",
        totalMs: 60 * 60_000,
        signal,
        onProgress: (fraction) => onProgress(Math.floor(fraction * 80)),
      });
    } catch (error) {
      if (!(error instanceof JobFailure) || error.code !== "download_failed") throw error;
      lastFailure = error;
      continue;
    }
    if ((await probeDurationMs(ctx.tools, dest, signal)) === null) {
      await rm(dest, { force: true });
      lastFailure = new JobFailure("download_failed", "B 站返回的音频无法解析");
      continue;
    }
    try {
      const audio = await prepareAudio(ctx.tools, dest, workDir, ctx.maxDurationMs, signal);
      onProgress(100);
      // DASH audio carries no picture: the cover is the platform's.
      return {
        title: part.title,
        ...audio,
        subtitles: null,
        coverUrl: part.coverUrl,
        coverPath: null,
        series: part.series,
      };
    } finally {
      await rm(dest, { force: true });
    }
  }
  throw lastFailure;
}
