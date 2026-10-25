// The one way pages talk to the API: every URL, method and response type comes from
// `routes` in @verbatim/contract. Sign-in, sign-out and password changes go through
// Better Auth's client instead (see ./auth.ts).
import {
  ApiError as ApiErrorBody,
  type ApiErrorCode,
  apiErrorStatus,
  type RouteDef,
  type RouteName,
  type Routes,
  routes,
} from "@verbatim/contract";
import type { z } from "zod";
import { takeEarly } from "./early";

/** Every failed call ends up as one of these. `network`: the API itself was not reached. */
export type ErrorCode = ApiErrorCode | "network" | "invalid_response";

export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** HTTP status, or null when the request never got a response. */
    readonly status: number | null,
    /** `message` is the server's own wording from a contract error body. */
    readonly fromServer = false,
    /** Given up on after waiting too long (a `network` error): asking again at once is no use. */
    readonly timedOut = false,
  ) {
    super(message);
  }
}

/**
 * How long a request may take before it counts as not having reached the server: `answer` until
 * the server starts answering, `body` for the rest of the answer to arrive.
 */
export type Patience = { answer: number; body: number };

/**
 * Reads answer within a few round trips or not at all, so ten seconds of silence means the
 * connection has stalled; the answer itself (a long transcript on a slow line) gets a minute.
 * Writes may be the server doing real work before it answers (testing a provider's key).
 */
const READ: Patience = { answer: 10_000, body: 60_000 };
const WRITE: Patience = { answer: 60_000, body: 60_000 };

/**
 * One request's clock: `within` fails the work, and stops the request, once its time is up, or
 * when the caller gives up (then with the caller's own abort, as `fetch` would).
 */
function deadline(outer: AbortSignal | undefined) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  let end: (reason: unknown) => void = () => undefined;
  const over = new Promise<never>((_, reject) => {
    end = (reason) => {
      reject(reason);
      controller.abort(reason);
    };
  });
  // Raced against below; on its own it must not count as an unhandled failure.
  over.catch(() => undefined);
  const cancel = () => end(outer?.reason ?? new DOMException("已取消", "AbortError"));
  if (outer?.aborted) cancel();
  else outer?.addEventListener("abort", cancel, { once: true });
  const expire = () => {
    expired = true;
    end(new ApiError("network", "等了太久，服务器没有回应", null, false, true));
  };
  return {
    signal: controller.signal,
    expired: () => expired,
    within<T>(ms: number | undefined, work: Promise<T>): Promise<T> {
      clearTimeout(timer);
      if (ms !== undefined) timer = setTimeout(expire, ms);
      return Promise.race([work, over]);
    },
    done() {
      clearTimeout(timer);
      outer?.removeEventListener("abort", cancel);
    },
  };
}

/** Input fields keep the schema's optionality but take the parsed types (no `unknown` from coerce). */
type Fields<S extends z.ZodType> = {
  [K in keyof z.input<S>]: K extends keyof z.output<S> ? z.output<S>[K] : never;
};

type ParamsArg<D> = D extends { params: infer P extends z.ZodType }
  ? { params: z.output<P> }
  : { params?: never };
type QueryArg<D> = D extends { query: infer Q extends z.ZodType }
  ? Record<string, never> extends Fields<Q>
    ? { query?: Fields<Q> }
    : { query: Fields<Q> }
  : { query?: never };
type BodyArg<D> = D extends { body: infer B }
  ? B extends z.ZodType
    ? { body: z.input<B> }
    : { body: BodyInit }
  : { body?: never };

export type Args<N extends RouteName> = ParamsArg<Routes[N]> &
  QueryArg<Routes[N]> &
  BodyArg<Routes[N]>;

export type DownloadedFile = { blob: Blob; filename: string | null };

export type Output<N extends RouteName> = Routes[N]["response"] extends z.ZodType
  ? z.output<Routes[N]["response"]>
  : Routes[N]["response"] extends "file"
    ? DownloadedFile
    : undefined;

type NeedsArgs<N extends RouteName> = Record<string, never> extends Args<N> ? false : true;
export type CallArgs<N extends RouteName> =
  NeedsArgs<N> extends true ? [args: Args<N>, init?: CallInit] : [args?: Args<N>, init?: CallInit];

export type CallInit = { signal?: AbortSignal; keepalive?: boolean };

/** Path plus query string for a route, e.g. for `<audio src>` on a `stream` route. */
export function routeUrl<N extends RouteName>(
  name: N,
  args: Pick<Args<N>, "params" | "query"> = {} as Pick<Args<N>, "params" | "query">,
): string {
  const def: RouteDef = routes[name];
  const params = (args.params ?? {}) as Record<string, unknown>;
  let path: string = def.path.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
    const value = params[key];
    if (value === undefined || value === null || value === "")
      throw new Error(`${name}: missing path parameter "${key}"`);
    return encodeURIComponent(String(value));
  });
  const query = (args.query ?? {}) as Record<string, unknown>;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) search.set(key, String(value));
  }
  const qs = search.toString();
  if (qs) path += `?${qs}`;
  return path;
}

const gatewayStatuses = new Set([502, 503, 504]);
/**
 * The proxy answering 502 or 503 for the API: the API is not taking requests (a release restarts
 * it: apps/api shutdown.ts), or it went away part-way through this one (a restart stops what is
 * still running after 20 seconds; a crash). Mostly the request never reached it, but not always:
 * a write may have been done. 504 is the proxy giving up on an API that was working on the
 * request, which may have been done too.
 */
const restartStatuses = new Set([502, 503]);

/** The proxy says the server is restarting (or went away while it had this request). */
export const isRestartAnswer = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.code === "network" &&
  error.status !== null &&
  restartStatuses.has(error.status);

/**
 * The writes sent again by themselves while the server restarts, because the server does not do
 * them twice (apps/api library.ts): a link already submitted is answered with its video
 * (`reused`), and notes already being written are not started again. Any other write may have
 * been done before the proxy answered; sent again it could be done twice (a second token) or
 * fail for having been done (删除: 找不到了; an upload's last step: 上传不存在), so the page says
 * the server is restarting and the person tries again.
 */
const SAFE_TWICE: Partial<Record<RouteName, (body: unknown) => boolean>> = {
  createVideo: (body) => (body as { kind?: unknown } | undefined)?.kind === "url",
  regenerateNotes: () => true,
};

/**
 * How long to wait before sending a request the restarting server did not take, each time: most
 * restarts are over within the first few seconds. After the last the request fails, given up on.
 */
const RESTART_WAITS_MS = [1_500, 3_000, 5_000];

/** Waits `ms`, or fails as `fetch` does when the caller gives up first. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("已取消", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

const statusToCode = new Map<number, ApiErrorCode>(
  Object.entries(apiErrorStatus).map(([code, status]) => [status, code as ApiErrorCode]),
);

/** Reads an error response. Bodies that are not the contract's `ApiError` fall back to the status. */
export async function errorFromResponse(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => "");
  return errorFromBody(res.status, text, res.statusText);
}

export function errorFromBody(status: number, text: string, statusText = ""): ApiError {
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON (a proxy error page, an empty body): use the status alone.
  }
  const parsed = ApiErrorBody.safeParse(body);
  // A proxy in front of the API answering for it (502/503/504): the API did not answer this one.
  if (!parsed.success && gatewayStatuses.has(status))
    return new ApiError(
      "network",
      restartStatuses.has(status) ? "服务器正在重启" : "服务器没有及时回应",
      status,
    );
  if (parsed.success)
    return new ApiError(parsed.data.error.code, parsed.data.error.message, status, true);
  return new ApiError(
    statusToCode.get(status) ?? "internal",
    statusText || `HTTP ${status}`,
    status,
  );
}

function filenameFrom(disposition: string | null): string | null {
  if (!disposition) return null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star.trim());
    } catch {
      // fall through to the plain form
    }
  }
  return /filename\s*=\s*"?([^";]+)"?/.exec(disposition)?.[1]?.trim() ?? null;
}

export type ApiClient = <N extends RouteName>(name: N, ...rest: CallArgs<N>) => Promise<Output<N>>;

export function createApiClient({
  baseUrl = "",
  fetch: fetchImpl = (input, init) => globalThis.fetch(input, init),
  early,
  patience = { read: READ, write: WRITE },
  restartWaits = RESTART_WAITS_MS,
}: {
  baseUrl?: string;
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
  /** An answer to a GET of exactly this URL that is already on its way (see ./early.ts). */
  early?: (url: string) => Promise<Response> | undefined;
  /** How long reads (GET) and writes may take; raw uploads take as long as they take. */
  patience?: { read: Patience; write: Patience };
  /** The waits before each new try while the server restarts (see `RESTART_WAITS_MS`). */
  restartWaits?: readonly number[];
} = {}): ApiClient {
  return async function call<N extends RouteName>(
    name: N,
    ...[args, init]: CallArgs<N>
  ): Promise<Output<N>> {
    const def: RouteDef = routes[name];
    const input = (args ?? {}) as { params?: unknown; query?: unknown; body?: unknown };
    const url = baseUrl + routeUrl(name, input as Pick<Args<N>, "params" | "query">);
    const headers: Record<string, string> = { Accept: "application/json" };
    let body: BodyInit | undefined;
    if (def.body === "raw") {
      body = input.body as BodyInit;
    } else if (def.body) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(input.body);
    }

    const wait = def.body === "raw" ? undefined : patience[def.method === "GET" ? "read" : "write"];
    async function once(): Promise<Output<N>> {
      const clock = deadline(init?.signal);
      try {
        let res: Response;
        try {
          const started = def.method === "GET" ? early?.(url) : undefined;
          res = await clock.within(
            wait?.answer,
            started ??
              fetchImpl(url, {
                method: def.method,
                headers,
                body,
                credentials: "include",
                signal: clock.signal,
                keepalive: init?.keepalive,
              }),
          );
        } catch (error) {
          // Out of time: not reached, like a dropped connection, so the page says so and retries.
          if (error instanceof ApiError) throw error;
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          throw new ApiError("network", "网络连接失败", null);
        }
        return await clock.within(wait?.body, read<N>(name, def, res, clock.expired));
      } finally {
        clock.done();
      }
    }

    // While the server restarts (a release) a read is sent again until it is back, and so is a
    // write it does not do twice; any other write, an upload's bytes among them, is not.
    const again = def.method === "GET" || SAFE_TWICE[name]?.(input.body) === true;
    for (let tries = 0; ; tries += 1) {
      try {
        return await once();
      } catch (error) {
        if (!isRestartAnswer(error) || !again) throw error;
        const before = restartWaits[tries];
        // Given up on: the page says so, and nothing behind it sends this one again at once.
        if (before === undefined) {
          const { message, status } = error as ApiError;
          throw new ApiError("network", message, status, false, true);
        }
        await pause(before, init?.signal);
      }
    }
  };
}

/** Turns an answer into the route's result, or into the error it carries. */
async function read<N extends RouteName>(
  name: N,
  def: RouteDef,
  res: Response,
  expired: () => boolean,
): Promise<Output<N>> {
  if (!res.ok) throw await errorFromResponse(res);

  const response = def.response;
  if (response === "empty" || response === "stream") return undefined as Output<N>;
  if (response === "file") {
    const file: DownloadedFile = {
      blob: await res.blob(),
      filename: filenameFrom(res.headers.get("Content-Disposition")),
    };
    return file as Output<N>;
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    // Cut off because its time was up: the caller is told that, not that the JSON was bad.
    if (expired()) throw new ApiError("network", "等了太久，服务器没有回应", null, false, true);
    throw new ApiError("invalid_response", "服务器返回的不是 JSON", res.status);
  }
  const parsed = response.safeParse(data);
  if (!parsed.success) {
    console.error(`[api] ${name}: response does not match the contract`, parsed.error.issues);
    throw new ApiError("invalid_response", "服务器返回的数据格式不对", res.status);
  }
  return parsed.data as Output<N>;
}

export const api = createApiClient({ early: takeEarly });

/**
 * Saves a downloaded file through a temporary object URL, as `name`. The page names it rather than
 * the server's `Content-Disposition`: the server builds its name from the whole title, hashtags
 * and all, up to 180 characters.
 */
export function saveFile(file: DownloadedFile, name: string): void {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
