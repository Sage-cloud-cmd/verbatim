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
};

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
