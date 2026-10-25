import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { FetchedMedia, Progress, RecognizedSource } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { HttpFailure, type HttpProblem, throwIfAborted } from "../failures";
import { COVER_FILE, coverFromMedia } from "../media/cover";
import { prepareAudio, tooLong } from "../media/prepare";
import { grabFrame, type MediaTools, probeDurationMs } from "../media/tools";
import { download } from "../net/download";
import { type CallPolicy, callProvider, type Fetch, isRecord } from "../net/http";
import { clipTitle } from "../title";
import { type DouyinGate, DouyinRefused } from "./douyin-gate";

const DETAIL_URL = "https://www.douyin.com/aweme/v1/web/aweme/detail/";
/** Where Douyin's embeddable player lives, and the app id it sends. */
const PLAYER_ORIGIN = "https://open.douyin.com";
const PLAYER_AID = "6383";

/**
 * The first Chrome of the two-week cycle: Chrome 153 came out on 2026-09-08, and from then on a new
 * major version every two weeks (before, every four). Google's announcement:
 * https://developer.chrome.com/blog/chrome-two-week-release
 */
const CHROME_ANCHOR = { major: 153, at: Date.UTC(2026, 8, 8) };
/** Two weeks, rounded up a day for the releases skipped around holidays. */
const CHROME_EVERY_MS = 15 * 24 * 3_600_000;
/** A new version reaches browsers over days: it counts once it has been out this long. */
const CHROME_ROLLOUT_MS = 7 * 24 * 3_600_000;

/**
 * The Chrome major version a desktop browser most likely has at `now`: counted from a known
 * release at one every 15 days, each a week after it came out. That stays at the newest or a
 * little behind it, as most browsers are; a version that is not out yet would stand out. Before
 * the anchor it keeps counting back, behind the four-weekly versions of then.
 */
export function chromeMajor(now: number): number {
  const since = now - CHROME_ANCHOR.at - CHROME_ROLLOUT_MS;
  return CHROME_ANCHOR.major + Math.floor(since / CHROME_EVERY_MS);
}

/**
 * An ordinary desktop Chrome of the version of the day: the browser the player's own request
 * comes from. Worked out per fetch, so a server left running does not drift into an old version.
 */
export function douyinUserAgent(now = Date.now()): string {
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor(now)}.0.0.0 Safari/537.36`;
}

/**
 * The detail request exactly as the embeddable player makes it: these headers and the two query
 * parameters. No cookie, no signature parameters.
 */
function detailHeaders(userAgent: string): Record<string, string> {
  return {
    "User-Agent": userAgent,
    Accept: "application/json, text/plain, */*",
    Origin: PLAYER_ORIGIN,
    Referer: `${PLAYER_ORIGIN}/`,
    "Sec-Fetch-Site": "same-site",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Dest": "empty",
  };
}

/**
 * One attempt, whatever comes of it: a refusal is never tried again, and a retry after a failed
 * connection would jump the gate's gap. Bounded like Bilibili's API calls otherwise.
 */
const DETAIL_POLICY: CallPolicy = {
  attempts: 1,
  delaysMs: [],
  headersMs: 15_000,
  idleMs: 15_000,
  deadline: () => Date.now() + 30_000,
  maxBytes: 2 * 1024 * 1024,
};

function downloadHeaders(userAgent: string): Record<string, string> {
  return {
    "User-Agent": userAgent,
    Referer: "https://www.douyin.com/",
    "Accept-Encoding": "identity",
  };
}

/** Addresses tried for one video before giving up: about two renditions' worth. */
export const DOUYIN_MAX_DOWNLOADS = 6;

/** Douyin's video CDNs, and its own hosts that redirect to them from the play path. */
const CDN_FAMILIES = ["zjcdn.com", "douyinvod.com"];
const PLAY_HOSTS = new Set(["www.douyin.com", "aweme.snssdk.com"]);
const PLAY_PATH = "/aweme/v1/play/";

/** Douyin's picture CDN, where a video's cover is. */
const COVER_FAMILIES = ["douyinpic.com"];
/** Cover addresses tried for one video: the cover and its mirror. */
export const DOUYIN_MAX_COVERS = 2;
/** Covers are a few hundred KB; anything near this is not one. */
const MAX_COVER_BYTES = 8 * 1024 * 1024;

export type DouyinContext = {
  fetch: Fetch;
  tools: MediaTools;
  maxDurationMs: number;
  maxDownloadBytes: number;
  /** Sent in place of `douyinUserAgent()` (see `PlatformsConfig.douyinUserAgent`). */
  chromeAgent?: string | null;
};

type Detail = Record<string, unknown>;

/**
 * A media address out of Douyin's answer (or a redirect from one) that the server may download:
 * https with no credentials and the default port, on `zjcdn.com` or `douyinvod.com` (or below
 * them), or the play path on exactly `www.douyin.com` / `aweme.snssdk.com`. Null for anything
 * else: the answer is not trusted to name where the server connects.
 */
export function checkDouyinMediaUrl(value: string | URL): URL | null {
  const address = plainHttps(value);
  if (address === null) return null;
  const play = PLAY_HOSTS.has(address.host) && address.url.pathname.startsWith(PLAY_PATH);
  return within(address.host, CDN_FAMILIES) || play ? address.url : null;
}

/**
 * A cover address out of Douyin's answer (or a redirect from one) that the server may download:
 * https with no credentials and the default port, on `douyinpic.com` or below it. Null for
 * anything else.
 */
export function checkDouyinCoverUrl(value: string | URL): URL | null {
  const address = plainHttps(value);
  return address !== null && within(address.host, COVER_FAMILIES) ? address.url : null;
}

/** An https address with no credentials and the default port, and its host in lower case. */
function plainHttps(value: string | URL): { url: URL; host: string } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }
  return { url, host: url.hostname.toLowerCase().replace(/\.$/, "") };
}

const within = (host: string, families: string[]): boolean =>
  families.some((family) => host === family || host.endsWith(`.${family}`));

function videoId(canonicalUrl: string): string {
  let url: URL | null = null;
  try {
    url = new URL(canonicalUrl);
  } catch {}
  const id = url && /^\/video\/([0-9]{8,32})$/.exec(url.pathname)?.[1];
  if (!id) throw new JobFailure("source_unsupported", "无法识别的抖音视频地址");
  return id;
}

/**
 * What a detail request that failed says about Douyin. A 4xx (403, 429, 444…) or a redirect, to a
 * verification page say, is Douyin turning the server away: a refusal, named for the log.
 * Anything else (no connection, a timeout, a 5xx, a body past the limit) only means the request
 * did not get through this once: null.
 */
export function douyinRefusal(problem: HttpProblem): string | null {
  if (problem.kind === "redirect") return "redirect";
  if (problem.kind === "status" && problem.status >= 400 && problem.status < 500) {
    return `HTTP ${problem.status}`;
  }
  return null;
}

/**
 * The video's detail, as the player gets it: `aweme_detail`, or null when Douyin answers that
 * there is nothing to show (`aweme_detail: null`, or only a `filter_detail`). Douyin turning the
 * server away is a refusal, for the gate to act on: a 4xx, a redirect, or a 200 whose body is
 * empty, not JSON or carries neither field. It names its kind, never what was received. A request
 * that merely did not get through fails this job and changes nothing else.
 */
async function requestDetail(
  ctx: DouyinContext,
  agent: string,
  id: string,
  signal: AbortSignal,
): Promise<Detail | null> {
  let body: Uint8Array;
  try {
    body = await callProvider({
      fetch: ctx.fetch,
      url: `${DETAIL_URL}?aweme_id=${id}&aid=${PLAYER_AID}`,
      init: { headers: detailHeaders(agent) },
      policy: DETAIL_POLICY,
      signal,
      secret: "",
    });
  } catch (error) {
    if (!(error instanceof HttpFailure)) throw error;
    const refusal = douyinRefusal(error.problem);
    if (refusal !== null) throw new DouyinRefused(refusal);
    throw new JobFailure(
      "download_failed",
      "连接抖音失败，请稍后重试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传",
    );
  }
  if (body.byteLength === 0) throw new DouyinRefused("empty");
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new DouyinRefused("not_json");
  }
  if (!isRecord(payload)) throw new DouyinRefused("not_json");
  if (isRecord(payload.aweme_detail)) return payload.aweme_detail;
  if (payload.aweme_detail === null || isRecord(payload.filter_detail)) return null;
  throw new DouyinRefused("no_detail");
}

const positive = (value: unknown): number =>
  typeof value === "number" && value > 0 ? value : Number.POSITIVE_INFINITY;

const ascending = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1);

/** `url_list` is an array, or lately an object of named addresses. */
function listed(container: unknown): unknown[] {
  if (!isRecord(container)) return [];
  const list = container.url_list;
  if (Array.isArray(list)) return list;
  return isRecord(list) ? [list.main_url, list.backup_url, list.fallback_url] : [];
}

/**
 * Where the sound can be downloaded from, best first: a separate audio track when the video has
 * one; else the muxed renditions from the smallest file up (those without a size after them, by
 * bitrate); last the default play address. Within each, Douyin's own order. Only trusted
 * addresses are kept.
 */
function mediaUrls(video: Detail): URL[] {
  const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
  const tracks = records(video.bit_rate_audio).flatMap((t) => [t.audio_meta, t.play_addr, t]);
  const renditions = records(video.bit_rate)
    .map((rendition) => ({
      address: rendition.play_addr,
      size: positive(isRecord(rendition.play_addr) ? rendition.play_addr.data_size : null),
      rate: positive(rendition.bit_rate),
    }))
    .sort((a, b) => ascending(a.size, b.size) || ascending(a.rate, b.rate))
    .map((rendition) => rendition.address);
  return [...tracks, ...renditions, video.play_addr].flatMap(listed).flatMap((address) => {
    const url = typeof address === "string" ? checkDouyinMediaUrl(address) : null;
    return url ? [url] : [];
  });
}

/**
 * Where the video's cover is, best first: the cover the author chose, then the frame Douyin made
 * one from. Only trusted addresses are kept.
 */
function coverUrls(video: Detail): URL[] {
  return [video.cover, video.origin_cover].flatMap(listed).flatMap((address) => {
    const url = typeof address === "string" ? checkDouyinCoverUrl(address) : null;
    return url ? [url] : [];
  });
}

/**
 * Douyin's own cover for the video, as `<workDir>/cover.jpg`: for sound that came without a
 * picture. Re-encoded, so the bytes that arrived are never served. Never fails the job: only an
 * abort is rethrown.
 */
async function coverFromDouyin(
  ctx: DouyinContext,
  agent: string,
  urls: URL[],
  workDir: string,
  signal: AbortSignal,
): Promise<string | null> {
  const original = join(workDir, "douyin-cover.download");
  const cover = join(workDir, COVER_FILE);
  for (const url of urls.slice(0, DOUYIN_MAX_COVERS)) {
    try {
      await download({
        fetch: ctx.fetch,
        url,
        headers: {
          ...downloadHeaders(agent),
          Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
        },
        followRedirect: (target) => {
          const hop = checkDouyinCoverUrl(target);
          if (hop === null) throw new JobFailure("download_failed", "抖音封面跳转到了不允许的地址");
          return hop;
        },
        maxBytes: MAX_COVER_BYTES,
        acceptContentType: (type) => type.startsWith("image/"),
        expected: "图片",
        onStatus: (status) =>
          new JobFailure("download_failed", `抖音封面下载失败（HTTP ${status}）`),
        dest: original,
        label: "抖音封面",
        totalMs: 30_000,
        signal,
      });
      if (await grabFrame(ctx.tools, original, cover, { imageOnly: true }, signal)) return cover;
    } catch {
      throwIfAborted(signal);
    } finally {
      await rm(original, { force: true });
    }
  }
  return null;
}

/** What the answer says about the video, or the reason it cannot be transcribed. */
function describeVideo(
  detail: Detail | null,
  id: string,
): { title: string; durationMs: number; urls: URL[]; covers: URL[] } {
  const status = detail && isRecord(detail.status) ? detail.status : {};
  const hidden = typeof status.private_status === "number" && status.private_status !== 0;
  if (detail === null || status.is_delete === true || hidden) {
    throw new JobFailure("source_unavailable", "这条抖音视频不公开或已被删除");
  }
  if (typeof detail.aweme_id === "string" && detail.aweme_id !== id) {
    throw new JobFailure("download_failed", "抖音返回的不是这条视频");
  }
  if (Array.isArray(detail.images) && detail.images.length > 0) {
    throw new JobFailure("source_unsupported", "这是抖音图文作品，没有可转录的视频");
  }
  const video = isRecord(detail.video) ? detail.video : {};
  const milliseconds = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
  // A caption becomes one line, as it does when the extension reads the same field.
  const caption =
    typeof detail.desc === "string" ? clipTitle(detail.desc.replace(/\s+/g, " ")) : "";
  return {
    title: caption === "" ? "抖音视频" : caption,
    durationMs: milliseconds(detail.duration) || milliseconds(video.duration),
    urls: mediaUrls(video),
    covers: coverUrls(video),
  };
}

/**
 * A public Douyin video, fetched the way its embeddable player does: one detail request (through
 * the gate, never retried), then the smallest media file from Douyin's CDN. No account, no
 * signature, nothing answered on a verification page: when Douyin says no, the job fails and the
 * gate keeps the server away for a while; when the request only did not get through, the job
 * fails and that is all. The cover is a frame of the video, or Douyin's own cover when only the
 * sound was downloaded. The signed media and cover addresses live only in this call.
 */
export async function fetchDouyin(
  ctx: DouyinContext,
  gate: DouyinGate,
  source: RecognizedSource,
  workDir: string,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<FetchedMedia> {
  const id = videoId(source.canonicalUrl);
  const agent = ctx.chromeAgent || douyinUserAgent();
  const detail = await gate.run(signal, () => requestDetail(ctx, agent, id, signal));
  const { title, durationMs, urls, covers } = describeVideo(detail, id);
  if (durationMs > ctx.maxDurationMs) throw tooLong(ctx.maxDurationMs);
  if (urls.length === 0) throw new JobFailure("download_failed", "抖音没有返回可用的视频地址");

  const dest = join(workDir, "douyin-media.mp4");
  let lastFailure = new JobFailure("download_failed", "抖音视频下载失败，请稍后重试");
  for (const url of urls.slice(0, DOUYIN_MAX_DOWNLOADS)) {
    try {
      await download({
        fetch: ctx.fetch,
        url,
        headers: downloadHeaders(agent),
        followRedirect: (target) => {
          const hop = checkDouyinMediaUrl(target);
          if (hop === null) throw new JobFailure("download_failed", "抖音视频跳转到了不允许的地址");
          return hop;
        },
        maxBytes: ctx.maxDownloadBytes,
        acceptContentType: (type) =>
          type.startsWith("video/") || type.startsWith("audio/") || type.endsWith("octet-stream"),
        onStatus: (status) =>
          new JobFailure("download_failed", `抖音视频下载失败（HTTP ${status}）`),
        dest,
        label: "抖音视频",
        totalMs: 60 * 60_000,
        signal,
        onProgress: (fraction) => onProgress(Math.floor(fraction * 80)),
      });
    } catch (error) {
      if (!(error instanceof JobFailure) || error.code !== "download_failed") throw error;
      lastFailure = error;
      continue;
    }
    try {
      // A 200 is not yet a video: only what ffprobe reads as media is accepted.
      if ((await probeDurationMs(ctx.tools, dest, signal)) === null) {
        lastFailure = new JobFailure("download_failed", "抖音返回的视频无法解析");
        continue;
      }
      const audio = await prepareAudio(ctx.tools, dest, workDir, ctx.maxDurationMs, signal);
      const coverPath =
        (await coverFromMedia(ctx.tools, dest, workDir, audio.durationMs, signal)) ??
        (await coverFromDouyin(ctx, agent, covers, workDir, signal));
      onProgress(100);
      return { title, ...audio, subtitles: null, coverUrl: null, coverPath };
    } finally {
      await rm(dest, { force: true });
    }
  }
  throw lastFailure;
}
