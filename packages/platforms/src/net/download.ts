import { open, rename, rm } from "node:fs/promises";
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
  /** Wall clock for the whole download. */
  totalMs: number;
  signal: AbortSignal;
  onProgress?: (fraction: number) => void;
};

/**
 * Streams one media file to disk within a byte limit. Failure details never contain the URL:
 * callers may pass short-lived signed addresses.
 */
export async function download(options: DownloadOptions): Promise<{ bytes: number; url: URL }> {
  const deadline = Date.now() + options.totalMs;
  let current = options.url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const exchange = await Exchange.open(
        options.fetch,
        current,
        { headers: options.headers },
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
        const declared = Number(exchange.header("content-length") ?? Number.NaN);
        if (Number.isFinite(declared) && declared > options.maxBytes) throw tooLarge(options.label);
        const bytes = await writeBody(exchange, options, declared);
        return { bytes, url: current };
      } finally {
        exchange.close();
      }
    }
    throw new JobFailure("download_failed", `${options.label}跳转次数过多`);
  } catch (error) {
    // Disk errors and bugs stay as they are (the worker records them as internal).
    if (!(error instanceof HttpFailure)) throw error;
    const kind = error.problem.kind;
    const reason = kind === "timeout" || kind === "deadline" ? "超时" : "失败";
    throw new JobFailure("download_failed", `${options.label}下载${reason}`);
  }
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

async function writeBody(
  exchange: Exchange,
  options: DownloadOptions,
  declared: number,
): Promise<number> {
  const partial = `${options.dest}.part`;
  await rm(partial, { force: true });
  const handle = await open(partial, "w");
  let total = 0;
  let finished = false;
  try {
    for await (const chunk of exchange.chunks()) {
      total += chunk.byteLength;
      if (total > options.maxBytes) throw tooLarge(options.label);
      await handle.write(chunk);
      if (options.onProgress && declared > 0) options.onProgress(Math.min(1, total / declared));
    }
    if (total === 0) throw new JobFailure("download_failed", `${options.label}内容为空`);
    await handle.close();
    finished = true;
    await rename(partial, options.dest);
    return total;
  } finally {
    if (!finished) await handle.close().catch(() => {});
    await rm(partial, { force: true });
  }
}
