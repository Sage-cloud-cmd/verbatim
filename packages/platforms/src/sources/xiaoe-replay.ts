import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { isXiaoeReplaySegment, JobFailure } from "@verbatim/core";
import { abortFailure, HttpFailure } from "../failures";
import { extractStreamAudio, type MediaTools, probeDurationMs } from "../media/tools";
import { Exchange, type Fetch, sleep } from "../net/http";

/*
 * A finished 小鹅通 live lesson's replay, from the signed HLS playlist the extension read on the
 * live page: the playlist, then its MPEG-TS segments, a few at a time, fed in order into ffmpeg,
 * which keeps only the sound. Nothing is sent but a User-Agent: no cookie, no Referer, no
 * redirect followed. The playlist and every segment address are signed; they live only inside
 * this call, and failures and log lines name the line (字节, 腾讯, 华为), never an address.
 */

export type ReplayContext = {
  fetch: Fetch;
  userAgent: string;
  tools: MediaTools;
  /** Most bytes read from the line, segments together; past it the download fails. */
  maxBytes: number;
  maxDurationMs: number;
  /** Segments in flight (or waiting their turn to be written) at once. */
  concurrency: number;
  /** Wall clock for this line, playlist to finished file. */
  totalMs: number;
  /** One line per download: the line's name, counts, bytes and time. */
  log: (line: string) => void;
  /** Pause before a segment's 2nd and 3rd attempt. */
  retryDelaysMs?: readonly number[];
};

export const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
export const MAX_SEGMENTS = 10_000;
export const MAX_SEGMENT_BYTES = 64 * 1024 * 1024;
const RETRY_DELAYS_MS = [1_000, 3_000];

const UNSUPPORTED = "这种小鹅通回放格式还不支持";
const EXPIRED = "小鹅通回放链接已失效，请刷新直播页后重新导入";

/** Which of the page's lines a host is, for log lines: the host's kind, never its address. */
function lineOf(url: URL): string {
  const host = url.hostname.toLowerCase();
  if (host.startsWith("v-tos-k.")) return "byte";
  if (host.startsWith("ttv-tos.")) return "tx";
  if (host.startsWith("htv-tos.")) return "hw";
  return "other";
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

export type ReplayPlaylist = { segments: URL[]; durationMs: number };

/** `#EXT-X-KEY:METHOD=AES-128,…` → `AES-128`. */
function methodOf(attributes: string): string {
  return /(?:^|,)\s*METHOD=([^,]*)/i.exec(attributes)?.[1]?.trim().toUpperCase() ?? "";
}

/**
 * The segments of a finished, unencrypted replay playlist: every segment on the playlist's own
 * host and passing core's `isXiaoeReplaySegment`, in order, with their `EXTINF` total. Anything
 * else (a master playlist, encryption, init sections, byte ranges, a list without `ENDLIST`) is
 * `source_unsupported`; a total past `maxDurationMs` is `media_too_long`.
 */
export function parseReplayPlaylist(
  text: string,
  base: URL,
  maxDurationMs: number,
): ReplayPlaylist {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines[0] !== "#EXTM3U") throw new JobFailure("source_unsupported", UNSUPPORTED);
  const segments: URL[] = [];
  let totalMs = 0;
  let pending: number | null = null;
  let ended = false;
  for (const line of lines.slice(1)) {
    if (line.startsWith("#")) {
      const colon = line.indexOf(":");
      const tag = (colon < 0 ? line : line.slice(0, colon)).toUpperCase();
      const value = colon < 0 ? "" : line.slice(colon + 1);
      switch (tag) {
        case "#EXT-X-STREAM-INF":
        case "#EXT-X-I-FRAME-STREAM-INF":
        case "#EXT-X-MEDIA":
        case "#EXT-X-MAP":
        case "#EXT-X-BYTERANGE":
          throw new JobFailure("source_unsupported", UNSUPPORTED);
        case "#EXT-X-KEY":
        case "#EXT-X-SESSION-KEY":
          if (methodOf(value) !== "NONE") throw new JobFailure("source_unsupported", UNSUPPORTED);
          break;
        case "#EXTINF": {
          const seconds = Number(value.split(",")[0]);
          if (!Number.isFinite(seconds) || seconds < 0) {
            throw new JobFailure("source_unsupported", UNSUPPORTED);
          }
          pending = seconds;
          break;
        }
        case "#EXT-X-ENDLIST":
          ended = true;
          break;
      }
      if (ended) break;
      continue;
    }
    if (pending === null) throw new JobFailure("source_unsupported", UNSUPPORTED);
    let url: URL;
    try {
      url = new URL(line, base);
    } catch {
      throw new JobFailure("source_unsupported", "小鹅通回放里有无效的分段地址");
    }
    if (!isXiaoeReplaySegment(url) || hostOf(url) !== hostOf(base)) {
      throw new JobFailure("source_unsupported", "小鹅通回放里有不受信任的分段地址");
    }
    segments.push(url);
    if (segments.length > MAX_SEGMENTS) {
      throw new JobFailure("source_unsupported", "小鹅通回放的分段太多");
    }
    totalMs += pending * 1000;
    pending = null;
  }
  if (!ended) {
    throw new JobFailure("source_unsupported", "小鹅通回放列表不完整（直播可能还没结束）");
  }
  if (segments.length === 0) throw new JobFailure("source_unsupported", "小鹅通回放里没有内容");
  const durationMs = Math.round(totalMs);
  if (durationMs > maxDurationMs) {
    throw new JobFailure("media_too_long", "小鹅通回放超过时长上限");
  }
  return { segments, durationMs };
}

function headers(ctx: ReplayContext, accept: string): Record<string, string> {
  return { "User-Agent": ctx.userAgent, Accept: accept, "Accept-Encoding": "identity" };
}

/** The status every request to the line shares: expired, refused or plainly failed. */
function statusFailure(status: number, what: string): JobFailure {
  if (status >= 300 && status < 400) {
    return new JobFailure("download_failed", `${what}发生了不受信任的跳转`);
  }
  if ([401, 403, 404, 410].includes(status)) return new JobFailure("source_unavailable", EXPIRED);
  return new JobFailure("download_failed", `${what}下载失败（HTTP ${status}）`);
}

async function fetchPlaylist(ctx: ReplayContext, url: URL, signal: AbortSignal): Promise<string> {
  let exchange: Exchange | null = null;
  try {
    exchange = await Exchange.open(
      ctx.fetch,
      url,
      { headers: headers(ctx, "application/vnd.apple.mpegurl,application/x-mpegurl,*/*;q=0.5") },
      { headersMs: 15_000, idleMs: 15_000, deadline: Date.now() + 20_000 },
      signal,
    );
    if (exchange.status < 200 || exchange.status >= 300) {
      throw statusFailure(exchange.status, "小鹅通回放列表");
    }
    return new TextDecoder().decode(await exchange.bytes(MAX_PLAYLIST_BYTES));
  } catch (error) {
    if (!(error instanceof HttpFailure)) throw error;
    if (error.problem.kind === "too_large") {
      throw new JobFailure("source_unsupported", "小鹅通回放列表太大");
    }
    const late = error.problem.kind === "timeout" || error.problem.kind === "deadline";
    throw new JobFailure("download_failed", `小鹅通回放列表下载${late ? "超时" : "失败"}`);
  } finally {
    exchange?.close();
  }
}

/** Not what a segment is: a page or a document where the video was meant to be. */
function notMedia(type: string): boolean {
  return type.startsWith("text/") || type.includes("json") || type.includes("xml");
}

/** One attempt at one segment. `HttpFailure`s are worth another attempt; `JobFailure`s are final. */
async function fetchSegmentOnce(
  ctx: ReplayContext,
  url: URL,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const exchange = await Exchange.open(
    ctx.fetch,
    url,
    { headers: headers(ctx, "video/mp2t,video/*;q=0.9,*/*;q=0.5") },
    { headersMs: 20_000, idleMs: 20_000, deadline: Date.now() + 120_000 },
    signal,
  );
  try {
    const status = exchange.status;
    if (status === 429 || status >= 500) {
      throw new HttpFailure({ kind: "status", status, code: null });
    }
    if (status < 200 || status >= 300) throw statusFailure(status, "小鹅通回放分段");
    const type = (exchange.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (type && notMedia(type)) {
      throw new JobFailure("download_failed", "小鹅通回放分段返回的不是视频内容");
    }
    const declared = Number(exchange.header("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > MAX_SEGMENT_BYTES) {
      throw new JobFailure("media_too_large", "小鹅通回放的分段超过大小上限");
    }
    const bytes = await exchange.bytes(MAX_SEGMENT_BYTES);
    if (bytes.byteLength === 0) throw new JobFailure("download_failed", "小鹅通回放分段内容为空");
    return bytes;
  } finally {
    exchange.close();
  }
}

/** One segment, with two more attempts for a dropped connection, a silence or a 5xx/429. */
async function fetchSegment(
  ctx: ReplayContext,
  url: URL,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const delays = ctx.retryDelaysMs ?? RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchSegmentOnce(ctx, url, signal);
    } catch (error) {
      if (!(error instanceof HttpFailure)) throw error;
      if (error.problem.kind === "too_large") {
        throw new JobFailure("media_too_large", "小鹅通回放的分段超过大小上限");
      }
      if (attempt >= delays.length) {
        const late = error.problem.kind === "timeout" || error.problem.kind === "deadline";
        throw new JobFailure("download_failed", `小鹅通回放分段下载${late ? "超时" : "失败"}`);
      }
      await sleep(delays[attempt] ?? 0, signal);
    }
  }
}

/**
 * Downloads one line's replay and keeps its sound as an M4A in `destDir`. Every segment must
 * arrive: one that cannot be had fails the whole download (nothing is skipped), and the finished
 * file must last as long as the playlist says, within max(5 s, 1 %).
 */
export async function downloadReplay(
  ctx: ReplayContext,
  playlistUrl: URL,
  destDir: string,
  signal: AbortSignal,
): Promise<{ path: string; bytes: number }> {
  const started = Date.now();
  const line = lineOf(playlistUrl);
  // Called off by the caller, by this line's own deadline, or by the first segment that fails:
  // whichever comes first is the reason every request still under way and ffmpeg stop with.
  const controller = new AbortController();
  const stop = (reason: unknown) => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  const onAbort = () => stop(signal.reason);
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  const deadline = setTimeout(
    () => stop(new JobFailure("download_failed", "小鹅通回放下载超时")),
    ctx.totalMs,
  );
  let written = 0;
  let received = 0;
  let total = 0;
  try {
    const text = await fetchPlaylist(ctx, playlistUrl, controller.signal);
    const playlist = parseReplayPlaylist(text, playlistUrl, ctx.maxDurationMs);
    const { segments } = playlist;
    total = segments.length;
    const lanes = Math.max(1, Math.floor(ctx.concurrency));
    const window = new Map<number, Promise<Uint8Array>>();
    const launch = (index: number) => {
      const url = segments[index];
      if (!url) return;
      const bytes = fetchSegment(ctx, url, controller.signal).then((body) => {
        received += body.byteLength;
        if (received > ctx.maxBytes) {
          throw new JobFailure("media_too_large", "小鹅通回放超过大小上限");
        }
        return body;
      });
      // The first failure stops the rest at once, not when its turn to be written comes.
      bytes.catch(stop);
      window.set(index, bytes);
    };
    const path = join(destDir, `${crypto.randomUUID()}.m4a`);
    await extractStreamAudio(
      ctx.tools,
      async (write) => {
        let launched = 0;
        for (let index = 0; index < segments.length; index++) {
          while (launched < segments.length && launched < index + lanes) launch(launched++);
          const body = await window.get(index);
          window.delete(index);
          if (!body) throw new Error("segment missing from the window");
          await write(body);
          written++;
        }
      },
      path,
      { timeoutMs: ctx.totalMs, signal: controller.signal },
    );
    const durationMs = await probeDurationMs(ctx.tools, path, controller.signal);
    const tolerance = Math.max(5_000, playlist.durationMs / 100);
    if (durationMs === null || Math.abs(durationMs - playlist.durationMs) > tolerance) {
      await rm(path, { force: true });
      throw new JobFailure("download_failed", "小鹅通回放音频不完整");
    }
    const bytes = (await stat(path)).size;
    ctx.log(
      `xiaoe replay: ${total} segments, ${mib(received)} MiB from the ${line} line in ${seconds(started)} s`,
    );
    return { path, bytes };
  } catch (error) {
    const failure =
      controller.signal.aborted && !(error instanceof JobFailure)
        ? abortFailure(controller.signal)
        : error;
    const code = failure instanceof JobFailure ? failure.code : "internal";
    ctx.log(
      `xiaoe replay: ${line} line failed (${code}) after ${written}/${total} segments, ${mib(received)} MiB, ${seconds(started)} s`,
    );
    throw failure;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", onAbort);
    // Requests still under way (after a failure) stop here.
    stop(new JobFailure("canceled"));
  }
}

function mib(bytes: number): string {
  return (bytes / 1024 ** 2).toFixed(1);
}

function seconds(since: number): string {
  return ((Date.now() - since) / 1000).toFixed(1);
}
