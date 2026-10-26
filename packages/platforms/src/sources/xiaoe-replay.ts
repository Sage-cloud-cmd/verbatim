import { rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { isXiaoeReplaySegment, JobFailure } from "@verbatim/core";
import { abortFailure, HttpFailure } from "../failures";
import { concatMp3, encodeStreamAudio, type MediaTools, probeDurationMs } from "../media/tools";
import { Exchange, type Fetch, sleep } from "../net/http";

/*
 * A finished 小鹅通 live lesson's replay, from the signed HLS playlist the extension read on the
 * live page: the playlist, then its MPEG-TS segments, a few at a time, fed in order into ffmpeg,
 * which keeps only the sound. A replay joined from several recordings (`#EXT-X-DISCONTINUITY`)
 * starts its timestamps, and maybe its sample rate, over at each join: every stretch between
 * joins goes to an ffmpeg of its own, encoded as `normalizeAudio` writes, and the pieces are
 * joined afterwards without re-encoding. A replay without joins is the same path, one stretch. Nothing is sent but a User-Agent: no cookie, no Referer, no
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

/** Which of the page's lines a host serves, its CDN or its VOD host: for log lines. */
const LINES: Record<string, string> = {
  "v-tos-k.xiaoeknow.com": "byte",
  "btt-vod.xiaoeknow.com": "byte",
  "ttv-tos.xet.tech": "tx",
  "encrypt-k-vod.xet.tech": "tx",
  "htv-tos.xet.tech": "hw",
  "c-vod.hw-cdn.xiaoeknow.com": "hw",
};

/**
 * The line a replay is on, by its playlist's host, or by its first segment's when the playlist is
 * on the joining service: the host's kind, never an address.
 */
function lineOf(playlist: URL, segments: readonly URL[]): string {
  const first = segments[0];
  return LINES[hostOf(playlist)] ?? (first ? LINES[hostOf(first)] : undefined) ?? "other";
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

/** One stretch between joins: its segments in order and their `EXTINF` total. */
export type ReplayPart = { segments: URL[]; durationMs: number };
export type ReplayPlaylist = { parts: ReplayPart[]; durationMs: number };

/** `#EXT-X-KEY:METHOD=AES-128,…` → `AES-128`. */
function methodOf(attributes: string): string {
  return /(?:^|,)\s*METHOD=([^,]*)/i.exec(attributes)?.[1]?.trim().toUpperCase() ?? "";
}

/**
 * The segments of a finished, unencrypted replay playlist, relative or absolute, each passing
 * core's `isXiaoeReplaySegment`, in order and cut into stretches at `#EXT-X-DISCONTINUITY`, with
 * their `EXTINF` totals. Anything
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
  const parts: ReplayPart[] = [];
  let part: ReplayPart = { segments: [], durationMs: 0 };
  let count = 0;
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
        case "#EXT-X-DISCONTINUITY":
          if (part.segments.length > 0) parts.push(part);
          part = { segments: [], durationMs: 0 };
          break;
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
    if (!isXiaoeReplaySegment(url)) {
      throw new JobFailure("source_unsupported", "小鹅通回放里有不受信任的分段地址");
    }
    part.segments.push(url);
    if (++count > MAX_SEGMENTS) {
      throw new JobFailure("source_unsupported", "小鹅通回放的分段太多");
    }
    part.durationMs += pending * 1000;
    pending = null;
  }
  if (part.segments.length > 0) parts.push(part);
  if (!ended) {
    throw new JobFailure("source_unsupported", "小鹅通回放列表不完整（直播可能还没结束）");
  }
  if (parts.length === 0) throw new JobFailure("source_unsupported", "小鹅通回放里没有内容");
  for (const each of parts) each.durationMs = Math.round(each.durationMs);
  const durationMs = parts.reduce((sum, each) => sum + each.durationMs, 0);
  if (durationMs > maxDurationMs) {
    throw new JobFailure("media_too_long", "小鹅通回放超过时长上限");
  }
  return { parts, durationMs };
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

/** Whether audio of `actualMs` is what a stretch of `expectedMs` should give: max(5 s, 1 %). */
function lastsAsLong(actualMs: number | null, expectedMs: number): boolean {
  return actualMs !== null && Math.abs(actualMs - expectedMs) <= Math.max(5_000, expectedMs / 100);
}

/**
 * Downloads one line's replay and keeps its sound as the MP3 `normalizeAudio` writes, in
 * `destDir`. Every segment must arrive: one that cannot be had fails the whole download (nothing
 * is skipped), and each stretch, and the finished file, must last as long as the playlist says,
 * within max(5 s, 1 %).
 */
export async function downloadReplay(
  ctx: ReplayContext,
  playlistUrl: URL,
  destDir: string,
  signal: AbortSignal,
): Promise<{ path: string; bytes: number }> {
  const started = Date.now();
  let line = lineOf(playlistUrl, []);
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
  const base = join(destDir, crypto.randomUUID());
  const pieces: string[] = [];
  let written = 0;
  let received = 0;
  let total = 0;
  try {
    const text = await fetchPlaylist(ctx, playlistUrl, controller.signal);
    const playlist = parseReplayPlaylist(text, playlistUrl, ctx.maxDurationMs);
    const segments = playlist.parts.flatMap((part) => part.segments);
    line = lineOf(playlistUrl, segments);
    total = segments.length;
    const lanes = Math.max(1, Math.floor(ctx.concurrency));
    // One window over the whole replay: the next stretch's segments are already on their way
    // while this one's ffmpeg finishes.
    const window = new Map<number, Promise<Uint8Array>>();
    let launched = 0;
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
    let from = 0;
    for (const [n, part] of playlist.parts.entries()) {
      const end = from + part.segments.length;
      const piece = `${base}-${n}.mp3`;
      pieces.push(piece);
      await encodeStreamAudio(
        ctx.tools,
        async (write) => {
          for (let index = from; index < end; index++) {
            while (launched < segments.length && launched < index + lanes) launch(launched++);
            const body = await window.get(index);
            window.delete(index);
            if (!body) throw new Error("segment missing from the window");
            await write(body);
            written++;
          }
        },
        piece,
        { timeoutMs: ctx.totalMs, signal: controller.signal },
      );
      const pieceMs = await probeDurationMs(ctx.tools, piece, controller.signal);
      if (!lastsAsLong(pieceMs, part.durationMs)) {
        throw new JobFailure("download_failed", "小鹅通回放音频不完整");
      }
      from = end;
    }
    const path = `${base}.mp3`;
    if (pieces.length === 1) await rename(pieces[0] ?? "", path);
    else await concatMp3(ctx.tools, pieces, path, controller.signal);
    if (
      !lastsAsLong(await probeDurationMs(ctx.tools, path, controller.signal), playlist.durationMs)
    ) {
      await rm(path, { force: true });
      throw new JobFailure("download_failed", "小鹅通回放音频不完整");
    }
    const bytes = (await stat(path)).size;
    ctx.log(
      `xiaoe replay: ${total} segments in ${pieces.length} part(s), ${mib(received)} MiB from the ${line} line in ${seconds(started)} s`,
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
    await Promise.all(pieces.map((piece) => rm(piece, { force: true })));
  }
}

function mib(bytes: number): string {
  return (bytes / 1024 ** 2).toFixed(1);
}

function seconds(since: number): string {
  return ((Date.now() - since) / 1000).toFixed(1);
}
