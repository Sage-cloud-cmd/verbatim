import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { RecognizedSource } from "@verbatim/core";
import { isXiaoeAudioAddress, isXiaoeReplayPlaylist, JobFailure } from "@verbatim/core";
import { download } from "../net/download";
import type { Fetch } from "../net/http";
import { downloadReplay, type ReplayContext } from "./xiaoe-replay";

export type EphemeralContext = {
  fetch: Fetch;
  userAgent: string;
  /** Largest single audio file (douyin, a xiaoe lesson's MP3). */
  maxBytes: number;
  /** What a 小鹅通 replay is read with, apart from the HTTP settings above. */
  replay: Omit<ReplayContext, "fetch" | "userAgent" | "totalMs">;
};

const MAX_URL_LENGTH = 12_000;

/**
 * The short-lived signed audio address the extension captured, if it points where that
 * platform really serves audio: douyin's audio-only objects on `douyinvod.com`, or xiaoe's MP3
 * on one of core's `XIAOE_AUDIO_HOSTS`. Always https, no credentials, default port.
 */
export function checkEphemeralUrl(
  platform: RecognizedSource["platform"],
  value: string,
): URL | null {
  if (value.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const path = url.pathname.toLowerCase();
  if (platform === "douyin") {
    const trusted = host === "douyinvod.com" || host.endsWith(".douyinvod.com");
    return trusted && path.includes("audio") ? url : null;
  }
  if (platform === "xiaoe") {
    return isXiaoeAudioAddress(url) ? url : null;
  }
  return null;
}

/**
 * How long one address may take, playlist and segments or the whole MP3: within the 20 minutes
 * the API gives the download as a whole (`import-downloads.ts`), so a line that crawls still
 * leaves its backup some time. A 3-hour replay takes about 7 minutes on the slowest line.
 */
export const EPHEMERAL_LINE_MS = 15 * 60_000;

/** Failures that say this address could not be had, not that the replay itself is wrong. */
const TRY_NEXT = new Set(["source_unavailable", "download_failed", "timed_out"]);

/**
 * Downloads the audio the extension pointed at, after the import request was answered. The
 * addresses exist only inside this call: failures describe the platform, never an address.
 *
 * A 小鹅通 replay (`mediaUrls` all replay playlists, core's `isXiaoeReplayPlaylist`) is tried line
 * by line: when one cannot be downloaded (expired, refused, cut off, too slow, incomplete) the
 * next starts from scratch, and the last one's failure is what is thrown. Addresses are all
 * checked before anything is downloaded; a replay that is not supported, too long or too large,
 * and the caller's abort, end it at once. Anything else (douyin's audio, a xiaoe lesson's MP3)
 * is one file: only the first address is used, and backups (the contract has them for replays
 * only) are ignored.
 */
export async function downloadEphemeral(
  ctx: EphemeralContext,
  source: RecognizedSource,
  mediaUrls: readonly [string, ...string[]],
  destDir: string,
  signal: AbortSignal,
): Promise<{ path: string; bytes: number }> {
  if (source.platform !== "douyin" && source.platform !== "xiaoe") {
    throw new JobFailure("source_unsupported", "只有抖音和小鹅通支持由扩展提供音频");
  }
  await mkdir(destDir, { recursive: true });
  const replays = source.platform === "xiaoe" ? mediaUrls.map(replayPlaylist) : [];
  const [first] = replays;
  if (first !== undefined && first !== null) {
    const lines = replays.filter((url): url is URL => url !== null);
    if (lines.length !== replays.length) {
      throw new JobFailure("source_unsupported", "页面提供的不是可信的小鹅通回放地址");
    }
    return downloadReplays(ctx, lines, destDir, signal);
  }
  return downloadFile(ctx, source, mediaUrls[0], destDir, signal);
}

function replayPlaylist(value: string): URL | null {
  if (value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value);
    return isXiaoeReplayPlaylist(url) ? url : null;
  } catch {
    return null;
  }
}

async function downloadReplays(
  ctx: EphemeralContext,
  lines: readonly URL[],
  destDir: string,
  signal: AbortSignal,
): Promise<{ path: string; bytes: number }> {
  const replay = {
    ...ctx.replay,
    fetch: ctx.fetch,
    userAgent: ctx.userAgent,
    totalMs: EPHEMERAL_LINE_MS,
  };
  let last: unknown = null;
  for (const line of lines) {
    try {
      return await downloadReplay(replay, line, destDir, signal);
    } catch (error) {
      // Each line cleans up after itself; what it left half-done is gone before the next starts.
      if (signal.aborted || !(error instanceof JobFailure) || !TRY_NEXT.has(error.code)) {
        throw error;
      }
      last = error;
    }
  }
  throw last;
}

/** Douyin's audio or a xiaoe lesson's MP3: one file, no redirects, `maxBytes` at most. */
async function downloadFile(
  ctx: EphemeralContext,
  source: RecognizedSource,
  mediaUrl: string,
  destDir: string,
  signal: AbortSignal,
): Promise<{ path: string; bytes: number }> {
  const douyin = source.platform === "douyin";
  const label = douyin ? "抖音音频" : "小鹅通音频";
  const url = checkEphemeralUrl(source.platform, mediaUrl);
  if (url === null) {
    throw new JobFailure("source_unsupported", `页面提供的不是可信的${label}地址`);
  }
  const path = join(destDir, `${crypto.randomUUID()}.${douyin ? "m4a" : "mp3"}`);
  const { bytes } = await download({
    fetch: ctx.fetch,
    url,
    headers: {
      "User-Agent": ctx.userAgent,
      Accept: "audio/*,video/mp4;q=0.9,application/octet-stream;q=0.8",
      "Accept-Encoding": "identity",
      Referer: douyin ? "https://www.douyin.com/" : source.canonicalUrl,
    },
    maxBytes: ctx.maxBytes,
    // Douyin labels its audio-only MP4 track video/mp4 now and then.
    acceptContentType: (type) =>
      type.startsWith("audio/") ||
      type.endsWith("octet-stream") ||
      (douyin && type === "video/mp4"),
    onStatus: (status) =>
      [401, 403, 404, 410].includes(status)
        ? new JobFailure("source_unavailable", `${label}链接已失效，请刷新视频页后重新导入`)
        : new JobFailure("download_failed", `${label}下载失败（HTTP ${status}）`),
    dest: path,
    label,
    totalMs: EPHEMERAL_LINE_MS,
    signal,
  });
  return { path, bytes };
}
