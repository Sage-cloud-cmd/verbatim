import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { FetchedMedia, Progress, RecognizedSource } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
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
): Promise<Record<string, unknown>> {
  try {
    const body = await callProvider({
      fetch: ctx.fetch,
      url: `${API}${path}`,
      init: { headers: headers(ctx, cookie) },
      policy: API_POLICY,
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

type Part = {
  aid: number;
  cid: number;
  title: string;
  durationMs: number;
  coverUrl: string | null;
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

/** Reads the video and the requested part. Multi-part titles become "标题 · 分 P 名". */
async function view(
  ctx: BilibiliHttp,
  id: string,
  page: number,
  cookie: string,
  signal: AbortSignal,
): Promise<Part> {
  const data = await videoInfo(ctx, id, cookie, signal);
  const pages = Array.isArray(data.pages) ? data.pages.filter(isRecord) : [];
  const title =
    typeof data.title === "string" && data.title.trim() !== "" ? data.title.trim() : "B 站视频";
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
    title: clipTitle(pages.length > 1 && partName !== "" ? `${title} · ${partName}` : title),
    durationMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0,
    coverUrl: bilibiliCover(data.pic),
  };
}

/** The lowest-bitrate DASH audio stream: its main address first, then the backups. */
async function audioUrls(
  ctx: BilibiliContext,
  part: Part,
  cookie: string,
  signal: AbortSignal,
): Promise<string[]> {
  const path = `/x/player/playurl?avid=${part.aid}&cid=${part.cid}&fnval=16`;
  const payload = await request(ctx, path, cookie, signal);
  const code = apiCode(payload);
  if (code !== 0) throw new JobFailure("source_unavailable", `B 站音频流获取失败（${code}）`);
  const data = isRecord(payload.data) ? payload.data : {};
  const dash = isRecord(data.dash) ? data.dash : {};
  const streams = (Array.isArray(dash.audio) ? dash.audio : []).filter(isRecord);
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

function parseCanonical(canonicalUrl: string): { id: string; page: number } {
  let url: URL | null = null;
  try {
    url = new URL(canonicalUrl);
  } catch {}
  const id = url && /^\/video\/(BV[0-9A-Za-z]{10}|av[0-9]+)$/.exec(url.pathname)?.[1];
  if (!url || !id) throw new JobFailure("source_unsupported", "无法识别的 B 站视频地址");
  return { id, page: Math.max(1, Number(url.searchParams.get("p") ?? "1") || 1) };
}

/**
 * The cover (`pic`, the same for every part) of the video a stored canonical link names. Null
 * when the link is not one or Bilibili says the video is gone; other failures throw, so the caller
 * can try again later.
 */
export async function findBilibiliCover(
  ctx: BilibiliHttp,
  cookies: GuestCookie,
  canonicalUrl: string,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const { id } = parseCanonical(canonicalUrl);
    const cookie = await cookies.get(ctx, signal);
    return bilibiliCover((await videoInfo(ctx, id, cookie, signal)).pic);
  } catch (error) {
    const gone =
      error instanceof JobFailure &&
      (error.code === "source_unavailable" || error.code === "source_unsupported");
    if (gone) return null;
    throw error;
  }
}

/**
 * Bilibili audio without login: metadata, then the cheapest DASH audio stream. Mirrors sometimes
 * answer 200 with junk, so every download is checked with ffprobe before it is accepted.
 */
export async function fetchBilibili(
  ctx: BilibiliContext,
  cookies: GuestCookie,
  source: RecognizedSource,
  workDir: string,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<FetchedMedia> {
  const { id, page } = parseCanonical(source.canonicalUrl);
  const cookie = await cookies.get(ctx, signal);
  const part = await view(ctx, id, page, cookie, signal);
  if (part.durationMs > ctx.maxDurationMs) throw tooLong(ctx.maxDurationMs);
  const urls = await audioUrls(ctx, part, cookie, signal);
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
      };
    } finally {
      await rm(dest, { force: true });
    }
  }
  throw lastFailure;
}
