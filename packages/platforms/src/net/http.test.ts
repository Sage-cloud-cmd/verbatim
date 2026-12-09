import { describe, expect, test } from "bun:test";
import { JobFailure } from "@verbatim/core";
import { HttpFailure, providerFailure } from "../failures";
import { runPool } from "../pool";
import { type CallPolicy, callProvider } from "./http";

/** Shaped like a provider code on purpose, so only the secret check can keep it out. */
const KEY = "sk0123456789abcdefXYZ";
const policy: CallPolicy = {
  attempts: 3,
  delaysMs: [0, 0],
  headersMs: 1_000,
  idleMs: 1_000,
  deadline: () => Date.now() + 5_000,
  maxBytes: 1024,
};

/** Answers with the scripted responses in order and counts requests. */
function scripted(...responses: (() => Response)[]) {
  const state = { requests: 0 };
  const fetch = (async (_: unknown, init?: RequestInit) => {
    const next = responses[Math.min(state.requests, responses.length - 1)];
    state.requests++;
    const response = next ? next() : new Response(null, { status: 500 });
    // Like the real fetch: anything but "manual" follows a redirect.
    if (init?.redirect !== "manual" && response.headers.has("location")) {
      state.requests++;
      return new Response("followed");
    }
    return response;
  }) as unknown as typeof globalThis.fetch;
  return { fetch, state };
}

const call = (fetch: typeof globalThis.fetch) =>
  callProvider({
    fetch,
    url: "https://api.example.com/v1/x",
    init: {},
    policy,
    signal: new AbortController().signal,
    secret: KEY,
  });

async function failure(promise: Promise<unknown>): Promise<HttpFailure> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpFailure) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

describe("callProvider", () => {
  test("retries 5xx and 429, then succeeds", async () => {
    const { fetch, state } = scripted(
      () => new Response("busy", { status: 503 }),
      () => new Response("slow down", { status: 429 }),
      () => new Response("ok"),
    );
    expect(new TextDecoder().decode(await call(fetch))).toBe("ok");
    expect(state.requests).toBe(3);
  });

  test("gives up after three attempts", async () => {
    const { fetch, state } = scripted(() => new Response("busy", { status: 502 }));
    expect((await failure(call(fetch))).problem).toMatchObject({ kind: "status", status: 502 });
    expect(state.requests).toBe(3);
  });

  test.each([
    [401, { code: "InvalidApiKey" }],
    [429, { error: { code: "insufficient_quota" } }],
    [400, { code: "InvalidParameter" }],
  ])("does not retry %i", async (status, body) => {
    const { fetch, state } = scripted(() => Response.json(body, { status }));
    await failure(call(fetch));
    expect(state.requests).toBe(1);
  });

  test("never follows a redirect", async () => {
    const { fetch, state } = scripted(
      () => new Response(null, { status: 307, headers: { location: "http://127.0.0.1/steal" } }),
    );
    expect((await failure(call(fetch))).problem.kind).toBe("redirect");
    expect(state.requests).toBe(1);
  });

  test("a response over the byte limit fails", async () => {
    const { fetch } = scripted(() => new Response(new Uint8Array(2048)));
    expect((await failure(call(fetch))).problem.kind).toBe("too_large");
  });

  test("the key never reaches a job failure, even when the provider echoes it", async () => {
    const { fetch } = scripted(() =>
      Response.json({ code: KEY, message: `Incorrect API key provided: ${KEY}` }, { status: 401 }),
    );
    const error = providerFailure("asr", "接口", await failure(call(fetch)));
    expect(error instanceof JobFailure && error.code).toBe("asr_auth_failed");
    expect(JSON.stringify([String(error), (error as JobFailure).detail])).not.toContain(
      "0123456789",
    );
  });

  test("the provider's words are kept without the key and stay out of logs", async () => {
    const { fetch } = scripted(() =>
      Response.json({ code: KEY, message: `Incorrect API key provided: ${KEY}` }, { status: 401 }),
    );
    const error = await failure(call(fetch));
    expect(error.providerMessage).toBe("Incorrect API key provided: ***");
    expect(Bun.inspect(error)).not.toContain("Incorrect");
  });

  test("an XML error body (OSS) gives its code, never its message", async () => {
    const xml = (code: string) => () =>
      new Response(
        `<?xml version="1.0"?><Error><Code>${code}</Code><Message>m ${KEY}</Message></Error>`,
        {
          status: 400,
          headers: { "content-type": "application/xml" },
        },
      );
    const error = await failure(call(scripted(xml("InvalidArgument")).fetch));
    expect(error.problem).toEqual({ kind: "status", status: 400, code: "InvalidArgument" });
    expect(error.providerMessage).toBeNull();
    const leaked = await failure(call(scripted(xml(KEY)).fetch));
    expect(leaked.problem).toEqual({ kind: "status", status: 400, code: null });
  });

  test("a first attempt that hangs is sent again after `firstHeadersMs`; the retry gets the full wait", async () => {
    let requests = 0;
    const fetch = (async (_: unknown, init?: RequestInit) => {
      requests++;
      const signal = init?.signal as AbortSignal;
      // The first request never answers; the second takes longer than the first try may wait.
      if (requests === 1) {
        return new Promise<Response>((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      }
      await Bun.sleep(150);
      return new Response("ok");
    }) as unknown as typeof globalThis.fetch;
    const started = performance.now();
    const answer = await callProvider({
      fetch,
      url: "https://api.example.com/v1/x",
      init: {},
      policy: { ...policy, headersMs: 2_000, firstHeadersMs: 50 },
      signal: new AbortController().signal,
      secret: KEY,
    });
    expect(new TextDecoder().decode(answer)).toBe("ok");
    expect(requests).toBe(2);
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  test("the caller's abort wins over retries", async () => {
    const controller = new AbortController();
    const fetch = (async () => {
      controller.abort(new JobFailure("timed_out"));
      return new Response("busy", { status: 503 });
    }) as unknown as typeof globalThis.fetch;
    const promise = callProvider({
      fetch,
      url: "https://x.example/",
      init: {},
      policy,
      signal: controller.signal,
      secret: "",
    });
    await expect(promise).rejects.toMatchObject({ code: "timed_out" });
  });
});

describe("runPool", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  test("results keep input order whatever order tasks finish in", async () => {
    const results = await runPool(
      [30, 5, 15, 1],
      () => 4,
      new AbortController().signal,
      async (ms) => {
        await sleep(ms);
        return ms;
      },
    );
    expect(results).toEqual([30, 5, 15, 1]);
  });

  test("never runs more than the limit, and follows a lowered limit", async () => {
    let limit = 3;
    let active = 0;
    const seen: number[] = [];
    await runPool(
      [1, 2, 3, 4, 5, 6, 7, 8],
      () => limit,
      new AbortController().signal,
      async (n) => {
        active++;
        seen.push(active);
        await sleep(5);
        if (n === 2) limit = 1;
        active--;
      },
    );
    expect(Math.max(...seen)).toBe(3);
    expect(seen.slice(-3)).toEqual([1, 1, 1]);
  });

  test("the first failure stops the rest and is what is thrown", async () => {
    const started: number[] = [];
    let siblingAborted = false;
    const run = runPool(
      [1, 2, 3, 4, 5],
      () => 2,
      new AbortController().signal,
      async (n, _, signal) => {
        started.push(n);
        if (n === 1) {
          await sleep(1);
          throw new Error("first");
        }
        await sleep(50);
        siblingAborted = signal.aborted;
      },
    );
    await expect(run).rejects.toThrow("first");
    expect(started).toEqual([1, 2]);
    expect(siblingAborted).toBe(true);
  });
});
