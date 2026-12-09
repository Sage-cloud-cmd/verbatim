import { open, rename, rm, stat } from "node:fs/promises";
import { JobFailure } from "@verbatim/core";
import { HttpFailure } from "../failures";
import { Exchange, type Fetch } from "./http";

/** Redirect hops a server-side download may follow; each hop is checked again. */
export const MAX_REDIRECTS = 6;

export type DownloadOptions = {
  fetch: Fetch;
  url: URL;
  headers: Record<string, string>;
  /** Checks a redirect target and returns it, or throws a `JobFailure`. Omit to refuse redirects. */
  followRedirect?: (target: URL) => URL;
  maxBytes: number;
  /** Lower-case media type without parameters; an absent Content-Type is always accepted. */
  acceptContentType: (type: string) => boolean;
  /** What a refused type should have been, in failure details. Default "音视频内容". */
  expected?: string;
  /** Turns a non-2xx status into the job's failure. */
  onStatus: (status: number) => JobFailure;
  /** Where the finished file goes; bytes land in `<dest>.part` first. */
  dest: string;
  /** Names the source in failure details, e.g. "B 站音频". Never a URL. */
  label: string;
  /** Wall clock for the whole download, a second attempt included. */
  totalMs: number;
  signal: AbortSignal;
  onProgress?: (fraction: number) => void;
  /**
   * Connections for a large file (`PARALLEL_MIN_BYTES` or more) whose server takes byte ranges.
   * Default `DOWNLOAD_CONNECTIONS`; 1 keeps one stream.
   */
  connections?: number;
  /** How long a connection may run under the speed it must keep; tests shrink it. */
  slowWindowMs?: number;
};

/**
 * Connections one large download uses. Measured from the server on 2026-12-09 against 学丞's
 * CDN in China: one connection 0.01-0.3 MB/s, sixteen side by side 7 MB/s, thirty-two 11 MB/s.
 * Three transcriptions run at once, so 48 connections at most.
 */
export const DOWNLOAD_CONNECTIONS = 16;
/** Files smaller than this come in one stream: a few seconds whichever way. */
export const PARALLEL_MIN_BYTES = 32 * 1024 * 1024;
/** One range request's share of a parallel download. */
export const PIECE_BYTES = 4 * 1024 * 1024;
/** Tries at one piece: a connection that drops or goes quiet is asked again for the rest of it. */
const PIECE_ATTEMPTS = 4;
/**
 * A connection that brings less than this over `SLOW_WINDOW_MS` is dropped and the rest of its
 * piece asked for on a new one. Seen on 2026-12-09: most new connections to 学丞's CDN ran at
 * 600 KB/s, a few at 6-14 KB/s, and each file waited ten minutes on its last slow piece.
 */
const SLOW_BYTES_PER_SECOND = 128 * 1024;
export const SLOW_WINDOW_MS = 6_000;
/**
 * New connections one piece may get for being slow; after that it goes on at whatever speed it
 * has, so a server that is slow for everyone is not asked again and again.
 */
const SLOW_RESTARTS = 8;

/** A connection dropped for being too slow: its piece goes on from where it got to. */
class SlowConnection extends Error {}

/** What the first answer that sent the file said about it, for picking up where it broke off. */
type Served = {
  /** The whole file's length, when the answer named it. */
  size: number | null;
  /** A strong ETag, else Last-Modified: what `If-Range` sends back. */
  validator: string | null;
};

/**
 * Streams one media file to disk within a byte limit. Failure details never contain the URL:
 * callers may pass short-lived signed addresses, and those live only inside this call.
 *
 * A connection that drops or goes quiet gets one more attempt, from the address the caller gave
 * with every redirect checked again as the first time: it asks for the rest of the file from the
 * byte it had got to (`Range`, honoured only for the same file: `If-Range`), and starts over when
 * the server sends the whole file instead. Whatever a server answers (a status, a type, a size)
 * is final, and so is running out of time: none of that is tried again.
 */
export async function download(given: DownloadOptions): Promise<{ bytes: number; url: URL }> {
  // A second attempt that has to start over reports nothing below what the first got to.
  let reached = 0;
  const report = given.onProgress;
  const options: DownloadOptions = report
    ? {
        ...given,
        onProgress: (fraction) => {
          if (fraction <= reached) return;
          reached = fraction;
          report(fraction);
        },
      }
    : given;
  const deadline = Date.now() + options.totalMs;
  const partial = `${options.dest}.part`;
  // Set by whichever attempt first gets the file sent.
  const first: { served: Served | null } = { served: null };
  let finished = false;
  try {
    await rm(partial, { force: true });
    for (let attempt = 1; ; attempt++) {
      const have = attempt === 1 ? 0 : await sizeOf(partial);
      const served = first.served;
      try {
        const done =
          served !== null && have > 0 && have === served.size
            ? // Every byte had come when the connection broke: nothing is left to ask for.
              await keep(partial, options.dest, have, options.url)
            : await attemptDownload(options, deadline, partial, { served, have }, (answer) => {
                first.served ??= answer;
              });
        finished = true;
        return done;
      } catch (error) {
        if (attempt >= 2 || !brokeOff(error) || options.signal.aborted) throw error;
      }
    }
  } catch (error) {
    // Disk errors and bugs stay as they are (the worker records them as internal).
    if (!(error instanceof HttpFailure)) throw error;
    const kind = error.problem.kind;
    const reason = kind === "timeout" || kind === "deadline" ? "超时" : "失败";
    throw new JobFailure("download_failed", `${options.label}下载${reason}`);
  } finally {
    if (!finished) await rm(partial, { force: true });
  }
}

/** The connection dropped or went quiet: worth one more attempt. Running out of time is not. */
function brokeOff(error: unknown): boolean {
  return (
    error instanceof HttpFailure &&
    (error.problem.kind === "network" || error.problem.kind === "timeout")
  );
}

async function sizeOf(path: string): Promise<number> {
  return stat(path).then(
    (file) => file.size,
    () => 0,
  );
}

async function keep(partial: string, dest: string, bytes: number, url: URL) {
  await rename(partial, dest);
  return { bytes, url };
}

/**
 * One request for the file, following redirects from `options.url`. With `have` bytes already in
 * `partial` it asks for the rest: an answer that is the rest of the same file is appended, an
 * answer that is the whole file replaces what was there. `onServed` hears what an answer that
 * sends the whole file says about it.
 */
async function attemptDownload(
  options: DownloadOptions,
  deadline: number,
  partial: string,
  { served, have }: { served: Served | null; have: number },
  onServed: (served: Served) => void,
): Promise<{ bytes: number; url: URL }> {
  const resume: Record<string, string> =
    have > 0
      ? { Range: `bytes=${have}-`, ...(served?.validator ? { "If-Range": served.validator } : {}) }
      : {};
  let current = options.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const exchange = await Exchange.open(
      options.fetch,
      current,
      { headers: { ...options.headers, ...resume } },
      // A connection that has sent nothing for 20 s is dead: give up on it rather than wait
      // a minute, so the next address (or the next attempt) gets its turn.
      { headersMs: 20_000, idleMs: 20_000, deadline },
      options.signal,
    );
    try {
      const status = exchange.status;
      if (status >= 300 && status < 400) {
        const location = exchange.header("location");
        if (!options.followRedirect || location === null) {
          throw new JobFailure("download_failed", `${options.label}发生了不受信任的跳转`);
        }
        current = options.followRedirect(resolveLocation(location, current, options.label));
        continue;
      }
      if (status < 200 || status >= 300) throw options.onStatus(status);
      const type = (exchange.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
      if (type && !options.acceptContentType(type)) {
        const expected = options.expected ?? "音视频内容";
        throw new JobFailure("download_failed", `${options.label}返回的不是${expected}`);
      }
      // The rest of the file, asked for. Without a `Range` a 206 is taken whole, as ever.
      const rest = have > 0 && status === 206;
      if (rest && !continuesAt(exchange.header("content-range"), have, served?.size ?? null)) {
        throw new JobFailure("download_failed", `${options.label}续传的内容对不上`);
      }
      const from = rest ? have : 0;
      const declared = Number(exchange.header("content-length") ?? Number.NaN);
      const size = Number.isFinite(declared) && declared >= 0 ? from + declared : null;
      if (size !== null && size > options.maxBytes) throw tooLarge(options.label);
      if (!rest) onServed({ size, validator: validatorOf(exchange) });
      const connections = options.connections ?? DOWNLOAD_CONNECTIONS;
      if (
        !rest &&
        connections > 1 &&
        size !== null &&
        size >= PARALLEL_MIN_BYTES &&
        exchange.header("accept-ranges")?.trim().toLowerCase() === "bytes"
      ) {
        // The file in ranges side by side, from where the redirects led; this answer is not read.
        exchange.close();
        const validator = validatorOf(exchange);
        const bytes = await parallelBody(options, deadline, partial, current, size, validator);
        return { bytes, url: current };
      }
      const bytes = await writeBody(exchange, options, partial, from, size);
      return { bytes, url: current };
    } finally {
      exchange.close();
    }
  }
  throw new JobFailure("download_failed", `${options.label}跳转次数过多`);
}

/**
 * Whether `Content-Range` says the answer is the file from byte `from` on, and of the size the
 * first answer gave when both name one: `bytes <from>-<last>/<size>`.
 */
function continuesAt(header: string | null, from: number, size: number | null): boolean {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header?.trim() ?? "");
  if (!match) return false;
  const [, start, last, total] = match;
  if (Number(start) !== from || Number(last) < from) return false;
  return size === null || total === "*" || Number(total) === size;
}

/** What `If-Range` may carry: a strong ETag (a weak one never matches), else Last-Modified. */
function validatorOf(exchange: Exchange): string | null {
  const etag = exchange.header("etag")?.trim();
  if (etag && !etag.startsWith("W/")) return etag;
  return exchange.header("last-modified")?.trim() || null;
}

function resolveLocation(location: string, base: URL, label: string): URL {
  try {
    return new URL(location, base);
  } catch {
    throw new JobFailure("download_failed", `${label}返回了无效的跳转地址`);
  }
}

function tooLarge(label: string): JobFailure {
  return new JobFailure("media_too_large", `${label}超过大小上限`);
}

/**
 * Writes the body into `partial` from byte `from` on (after what is there, or in place of it when
 * `from` is 0) and moves the finished file to `dest`. When the body breaks off, what came stays
 * in `partial` for the caller to pick up or remove.
 */
async function writeBody(
  exchange: Exchange,
  options: DownloadOptions,
  partial: string,
  from: number,
  size: number | null,
): Promise<number> {
  const handle = await open(partial, from > 0 ? "a" : "w");
  let total = from;
  let closed = false;
  try {
    for await (const chunk of exchange.chunks()) {
      total += chunk.byteLength;
      if (total > options.maxBytes) throw tooLarge(options.label);
      await handle.write(chunk);
      if (options.onProgress && size !== null && size > 0) {
        options.onProgress(Math.min(1, total / size));
      }
    }
    if (total === 0) throw new JobFailure("download_failed", `${options.label}内容为空`);
    await handle.close();
    closed = true;
    await rename(partial, options.dest);
    return total;
  } finally {
    if (!closed) await handle.close().catch(() => {});
  }
}

/**
 * The file in `PIECE_BYTES` ranges, `options.connections` at a time, each written where it
 * belongs in `partial`, which then goes to `dest`. Every answer must be that very range of the
 * same file (206, `Content-Range` from its first byte, of the same size, `If-Range` sent); a
 * piece whose connection drops or goes quiet is asked again for the bytes it still lacks, up to
 * `PIECE_ATTEMPTS` times. Any other trouble stops every connection and fails the download as a
 * `JobFailure`, `partial` removed: nothing is left for a resume to mistake for a whole file.
 */
async function parallelBody(
  options: DownloadOptions,
  deadline: number,
  partial: string,
  url: URL,
  size: number,
  validator: string | null,
): Promise<number> {
  const pieces: { start: number; end: number }[] = [];
  for (let start = 0; start < size; start += PIECE_BYTES) {
    pieces.push({ start, end: Math.min(size, start + PIECE_BYTES) - 1 });
  }
  const stop = new AbortController();
  const onAbort = () => stop.abort(options.signal.reason);
  options.signal.addEventListener("abort", onAbort, { once: true });
  const handle = await open(partial, "w");
  let received = 0;
  let next = 0;
  let closed = false;
  try {
    await handle.truncate(size);
    const one = async (piece: { start: number; end: number }) => {
      let at = piece.start;
      let restarts = 0;
      for (let attempt = 1; at <= piece.end; attempt++) {
        try {
          // What is written stays written: a retry asks only for the rest of the piece.
          await fetchRange(
            options,
            deadline,
            url,
            size,
            validator,
            at,
            piece.end,
            stop.signal,
            restarts < SLOW_RESTARTS,
            async (chunk, offset) => {
              await handle.write(chunk, 0, chunk.byteLength, offset);
              at = offset + chunk.byteLength;
              received += chunk.byteLength;
              options.onProgress?.(Math.min(1, received / size));
            },
          );
        } catch (error) {
          if (error instanceof SlowConnection && !stop.signal.aborted) {
            // A new connection is not a failed try.
            restarts++;
            attempt--;
            continue;
          }
          if (attempt >= PIECE_ATTEMPTS || !brokeOff(error) || stop.signal.aborted) throw error;
          continue;
        }
        // An answer that ended before the piece did counts as a try too: never asked for good.
        if (at <= piece.end && attempt >= PIECE_ATTEMPTS) {
          throw new JobFailure("download_failed", `${options.label}分段下载不完整`);
        }
      }
    };
    const lane = async () => {
      while (next < pieces.length && !stop.signal.aborted) {
        const piece = pieces[next++];
        if (piece) await one(piece);
      }
    };
    const lanes = Math.min(options.connections ?? DOWNLOAD_CONNECTIONS, pieces.length);
    const running = Array.from({ length: lanes }, () =>
      lane().catch((error: unknown) => {
        stop.abort(error);
        throw error;
      }),
    );
    const results = await Promise.allSettled(running);
    const failed = results.find((result) => result.status === "rejected");
    if (options.signal.aborted) throw options.signal.reason;
    if (failed) throw (failed as PromiseRejectedResult).reason;
    if (received !== size)
      throw new JobFailure("download_failed", `${options.label}分段下载不完整`);
    await handle.close();
    closed = true;
    await rename(partial, options.dest);
    return size;
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason;
    if (error instanceof JobFailure) throw error;
    const kind = error instanceof HttpFailure ? error.problem.kind : null;
    const reason = kind === "timeout" || kind === "deadline" ? "超时" : "失败";
    throw new JobFailure("download_failed", `${options.label}下载${reason}`);
  } finally {
    options.signal.removeEventListener("abort", onAbort);
    if (!closed) await handle.close().catch(() => {});
    if (!closed) await rm(partial, { force: true });
  }
}

/**
 * Bytes `from` to `last` of the file, each chunk handed to `write` at its offset as it comes.
 * Returns the offset reached: `last + 1` when the range came whole, less when the body ended
 * early (the caller asks again from there).
 */
async function fetchRange(
  options: DownloadOptions,
  deadline: number,
  url: URL,
  size: number,
  validator: string | null,
  from: number,
  last: number,
  signal: AbortSignal,
  /** Whether to drop this connection for being too slow (see `SLOW_BYTES_PER_SECOND`). */
  watchSpeed: boolean,
  write: (chunk: Uint8Array, offset: number) => Promise<void>,
): Promise<number> {
  const window = options.slowWindowMs ?? SLOW_WINDOW_MS;
  const slow = new AbortController();
  let at = from;
  // Where the connection stood at each check; the oldest one a window back is compared with now.
  const marks: { time: number; at: number }[] = [{ time: Date.now(), at }];
  const watch = watchSpeed
    ? setInterval(
        () => {
          const now = Date.now();
          marks.push({ time: now, at });
          while (marks.length > 1 && (marks[1]?.time ?? now) <= now - window) marks.shift();
          const oldest = marks[0];
          if (!oldest || now - oldest.time < window) return;
          const rate = ((at - oldest.at) * 1000) / (now - oldest.time);
          if (rate < SLOW_BYTES_PER_SECOND) slow.abort();
        },
        Math.max(1, Math.floor(window / 6)),
      )
    : undefined;
  try {
    return await rangeBody(
      options,
      deadline,
      url,
      size,
      validator,
      from,
      last,
      AbortSignal.any([signal, slow.signal]),
      async (chunk, offset) => {
        await write(chunk, offset);
        at = offset + chunk.byteLength;
      },
    );
  } catch (error) {
    if (slow.signal.aborted && !signal.aborted) throw new SlowConnection();
    throw error;
  } finally {
    clearInterval(watch);
  }
}

/** One range request and its body (see `fetchRange`). */
async function rangeBody(
  options: DownloadOptions,
  deadline: number,
  url: URL,
  size: number,
  validator: string | null,
  from: number,
  last: number,
  signal: AbortSignal,
  write: (chunk: Uint8Array, offset: number) => Promise<void>,
): Promise<number> {
  const exchange = await Exchange.open(
    options.fetch,
    url,
    {
      headers: {
        ...options.headers,
        Range: `bytes=${from}-${last}`,
        ...(validator ? { "If-Range": validator } : {}),
      },
    },
    { headersMs: 20_000, idleMs: 20_000, deadline },
    signal,
  );
  try {
    if (exchange.status !== 206) {
      if (exchange.status >= 200 && exchange.status < 300) {
        throw new JobFailure("download_failed", `${options.label}分段下载的内容对不上`);
      }
      throw exchange.status >= 300 && exchange.status < 400
        ? new JobFailure("download_failed", `${options.label}发生了不受信任的跳转`)
        : options.onStatus(exchange.status);
    }
    if (!continuesAt(exchange.header("content-range"), from, size)) {
      throw new JobFailure("download_failed", `${options.label}分段下载的内容对不上`);
    }
    let at = from;
    for await (const chunk of exchange.chunks()) {
      const room = last + 1 - at;
      const take = chunk.byteLength > room ? chunk.subarray(0, room) : chunk;
      if (take.byteLength > 0) await write(take, at);
      at += take.byteLength;
      if (at > last) break;
    }
    return at;
  } finally {
    exchange.close();
  }
}
