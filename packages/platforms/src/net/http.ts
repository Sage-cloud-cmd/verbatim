import { JobFailure } from "@verbatim/core";
import {
  abortFailure,
  HttpFailure,
  type HttpProblem,
  invalidResponse,
  isRetryable,
  providerSentence,
  safeCode,
} from "../failures";

export type Fetch = typeof fetch;

type Timing = {
  /** Longest wait for response headers. */
  headersMs: number;
  /** Longest silence between two body chunks. */
  idleMs: number;
  /** Epoch milliseconds by which the whole exchange must be done. */
  deadline: number;
};

type Timer = ReturnType<typeof setTimeout>;

/** Ties one exchange's timers to the caller's signal and remembers which one fired. */
class Guard {
  readonly controller = new AbortController();
  private why: "timeout" | "deadline" | null = null;
  private idle: Timer | undefined;
  private readonly total: Timer;
  private readonly onParentAbort = () => this.controller.abort();

  constructor(
    private readonly parent: AbortSignal,
    private readonly timing: Timing,
  ) {
    if (parent.aborted) this.controller.abort();
    else parent.addEventListener("abort", this.onParentAbort, { once: true });
    this.total = setTimeout(() => this.fire("deadline"), Math.max(0, timing.deadline - Date.now()));
    this.touch(timing.headersMs);
  }

  touch(ms = this.timing.idleMs): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.fire("timeout"), ms);
  }

  private fire(why: "timeout" | "deadline"): void {
    this.why ??= why;
    this.controller.abort();
  }

  /** Our own timers become `HttpFailure`s; the caller's abort becomes its `JobFailure`. */
  translate(error: unknown): Error {
    if (error instanceof HttpFailure || error instanceof JobFailure) return error;
    if (this.parent.aborted) return abortFailure(this.parent);
    if (this.why !== null) return new HttpFailure({ kind: this.why });
    return new HttpFailure({ kind: "network" });
  }

  dispose(): void {
    clearTimeout(this.idle);
    clearTimeout(this.total);
    this.parent.removeEventListener("abort", this.onParentAbort);
  }
}

/**
 * One request with redirects left to the caller (`redirect: "manual"`), bounded waits and the
 * caller's abort signal. Always `close()` it, even after reading the body.
 */
export class Exchange {
  private constructor(
    private readonly response: Response,
    private readonly guard: Guard,
  ) {}

  static async open(
    fetchFn: Fetch,
    url: string | URL,
    init: RequestInit,
    timing: Timing,
    signal: AbortSignal,
  ): Promise<Exchange> {
    const guard = new Guard(signal, timing);
    try {
      const response = await fetchFn(url, {
        ...init,
        redirect: "manual",
        signal: guard.controller.signal,
      });
      guard.touch();
      return new Exchange(response, guard);
    } catch (error) {
      guard.dispose();
      throw guard.translate(error);
    }
  }

  get status(): number {
    return this.response.status;
  }

  header(name: string): string | null {
    return this.response.headers.get(name);
  }

  async *chunks(): AsyncGenerator<Uint8Array> {
    const body = this.response.body;
    if (body === null) return;
    const reader = body.getReader();
    let done = false;
    try {
      while (true) {
        let result: Awaited<ReturnType<typeof reader.read>>;
        try {
          result = await reader.read();
        } catch (error) {
          throw this.guard.translate(error);
        }
        if (result.done) {
          done = true;
          return;
        }
        this.guard.touch();
        yield result.value;
      }
    } finally {
      if (!done) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async bytes(maxBytes: number): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of this.chunks()) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new HttpFailure({ kind: "too_large" });
      parts.push(chunk);
    }
    return concatBytes(parts, total);
  }

  close(): void {
    this.guard.dispose();
    this.guard.controller.abort();
  }
}

export function concatBytes(parts: readonly Uint8Array[], total?: number): Uint8Array {
  const out = new Uint8Array(total ?? parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** How a provider request is bounded and retried. */
export type CallPolicy = {
  attempts: number;
  /** Pause before the 2nd, 3rd… attempt. */
  delaysMs: readonly number[];
  headersMs: number;
  /**
   * How long the first attempt waits for an answer, when shorter than `headersMs`: a request that
   * is merely stuck is sent again sooner, while the retries keep the full patience.
   */
  firstHeadersMs?: number;
  idleMs: number;
  /** Epoch deadline for one attempt, asked for when the attempt starts. */
  deadline: () => number;
  maxBytes: number;
};

/** Transcription: 3 attempts (2 s, 4 s apart), 60 s idle, 240 s per response, 5 MB. */
export const TRANSCRIBE_POLICY: CallPolicy = {
  attempts: 3,
  delaysMs: [2_000, 4_000],
  headersMs: 60_000,
  idleMs: 60_000,
  deadline: () => Date.now() + 240_000,
  maxBytes: 5 * 1024 * 1024,
};

/** Settings-page probes: one attempt each, 10 s idle, 20 s for the whole test, 4 MB. */
export function probePolicy(): CallPolicy {
  const end = Date.now() + 20_000;
  return {
    attempts: 1,
    delaysMs: [],
    headersMs: 10_000,
    idleMs: 10_000,
    deadline: () => end,
    maxBytes: 4 * 1024 * 1024,
  };
}

export type ProviderRequest = {
  fetch: Fetch;
  url: string;
  init: RequestInit;
  policy: CallPolicy;
  signal: AbortSignal;
  /** The key in use, so an error code that echoes it is dropped. */
  secret: string;
};

/**
 * Runs `attempt` until it succeeds, fails with something `retryable` rejects, or runs out of
 * attempts. `onFailure` sees every failed attempt (the notes pool slows down on congestion).
 */
export async function withRetry<T>(
  options: {
    attempts: number;
    delaysMs: readonly number[];
    signal: AbortSignal;
    retryable: (problem: HttpProblem) => boolean;
    onFailure?: (problem: HttpProblem) => void;
  },
  attempt: (n: number) => Promise<T>,
): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await attempt(n);
    } catch (error) {
      if (!(error instanceof HttpFailure)) throw error;
      options.onFailure?.(error.problem);
      if (n >= options.attempts || !options.retryable(error.problem)) throw error;
      await sleep(options.delaysMs[n - 1] ?? 0, options.signal);
    }
  }
}

/** A 2xx body, or an `HttpFailure`. Redirects are refused, never followed. */
export function callProvider(request: ProviderRequest): Promise<Uint8Array> {
  const { policy, signal } = request;
  return withRetry(
    { attempts: policy.attempts, delaysMs: policy.delaysMs, signal, retryable: isRetryable },
    (n) =>
      callOnce(
        n === 1 && policy.firstHeadersMs !== undefined
          ? {
              ...request,
              policy: { ...policy, headersMs: Math.min(policy.headersMs, policy.firstHeadersMs) },
            }
          : request,
      ),
  );
}

async function callOnce(request: ProviderRequest): Promise<Uint8Array> {
  const exchange = await openProvider(request);
  try {
    return await exchange.bytes(request.policy.maxBytes);
  } finally {
    exchange.close();
  }
}

/**
 * Opens a provider request and returns the exchange only for a 2xx answer; 3xx and error
 * statuses become `HttpFailure`s carrying the provider's code.
 */
export async function openProvider({
  fetch,
  url,
  init,
  policy,
  signal,
  secret,
}: ProviderRequest): Promise<Exchange> {
  const deadline = policy.deadline();
  if (deadline <= Date.now()) throw new HttpFailure({ kind: "deadline" });
  const timing = { headersMs: policy.headersMs, idleMs: policy.idleMs, deadline };
  const exchange = await Exchange.open(fetch, url, init, timing, signal);
  const status = exchange.status;
  if (status >= 200 && status < 300) return exchange;
  try {
    if (status >= 300 && status < 400) throw new HttpFailure({ kind: "redirect" });
    const { code, message } = await errorBody(exchange, secret);
    throw new HttpFailure({ kind: "status", status, code }, message);
  } finally {
    exchange.close();
  }
}

type ErrorBody = { code: string | null; message: string | null };

/** The `<Code>` of an XML error body, as OSS answers: `<Error><Code>InvalidArgument</Code>…`. */
function xmlCode(bytes: Uint8Array, secret: string): string | null {
  const match = /<Code>([^<]{1,64})<\/Code>/.exec(new TextDecoder().decode(bytes));
  return safeCode(match?.[1], secret);
}

/**
 * From an error body: the provider's machine code (`{code}`, `{error:{code|type}}` or
 * `{detail:{status}}`, or OSS's XML `<Code>`) and its own sentence (`{error:{message}}`,
 * `{message}`, `{error:"…"}` or `{detail:{message}}`), each when there is one.
 */
async function errorBody(exchange: Exchange, secret: string): Promise<ErrorBody> {
  try {
    const bytes = await exchange.bytes(16 * 1024);
    let payload: unknown;
    try {
      payload = parseJson(bytes);
    } catch {
      return { code: xmlCode(bytes, secret), message: null };
    }
    if (!isRecord(payload)) return { code: null, message: null };
    const nested = isRecord(payload.error) ? payload.error : {};
    // ElevenLabs: `{detail:{status,message}}`.
    const detail = isRecord(payload.detail) ? payload.detail : {};
    const message = providerSentence(
      nested.message ?? payload.message ?? payload.error ?? detail.message,
      secret,
    );
    for (const candidate of [nested.code, payload.code, nested.type, detail.status]) {
      const code = safeCode(candidate, secret);
      if (code !== null) return { code, message };
    }
    return { code: null, message };
  } catch (error) {
    if (error instanceof JobFailure) throw error;
    return { code: null, message: null };
  }
}

export function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw invalidResponse();
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortFailure(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortFailure(signal));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
