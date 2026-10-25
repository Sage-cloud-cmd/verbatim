import { expect, spyOn, test } from "bun:test";
import { ApiError, createApiClient, routeUrl } from "./client";

type Seen = { url: string; init: RequestInit };

/** `restartWaits`: how long to wait before each new try while the server restarts (short here). */
function clientReturning(response: () => Response, restartWaits: readonly number[] = [1, 1, 1]) {
  const seen: Seen[] = [];
  const call = createApiClient({
    baseUrl: "http://verbatim.test",
    restartWaits,
    fetch: async (url, init) => {
      seen.push({ url, init });
      return response();
    },
  });
  return { call, seen };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const video = {
  id: "v1",
  title: "t",
  platform: "web",
  sourceUrl: "https://example.com/a.mp3",
  durationMs: null,
  createdAt: "2026-09-01T00:00:00.000Z",
  transcript: { state: "queued", position: 1 },
  notes: { state: "waiting" },
  coverUrl: null,
};

test("path params are encoded and undefined query values are dropped", () => {
  expect(
    routeUrl("getTranscript", {
      params: { id: "a/b c" },
      query: { fromMs: 1500, cursor: undefined, limit: 1000 },
    }),
  ).toBe("/api/videos/a%2Fb%20c/transcript?fromMs=1500&limit=1000");
});

test("a missing path parameter is an error, not a request to the wrong URL", () => {
  expect(() => routeUrl("getVideo", { params: { id: "" } })).toThrow();
});

test("requests use the route's method and send JSON bodies", async () => {
  const { call, seen } = clientReturning(() => json({ video, reused: false }));
  const result = await call("createVideo", {
    body: { kind: "url", url: "https://example.com/a.mp3" },
  });
  expect(result.reused).toBe(false);
  expect(seen[0]?.url).toBe("http://verbatim.test/api/videos");
  expect(seen[0]?.init.method).toBe("POST");
  expect(seen[0]?.init.body).toBe(
    JSON.stringify({ kind: "url", url: "https://example.com/a.mp3" }),
  );
  const headers = seen[0]?.init.headers as Record<string, string> | undefined;
  expect(headers?.["Content-Type"]).toBe("application/json");
});

test("contract error bodies become ApiError with their code and status", async () => {
  const { call } = clientReturning(() =>
    json({ error: { code: "limit_reached", message: "too many" } }, 429),
  );
  const error = await call("createVideo", { body: { kind: "url", url: "https://e.com/x" } }).catch(
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ code: "limit_reached", status: 429, message: "too many" });
});

test("non-contract error bodies fall back to the code for the status", async () => {
  const { call } = clientReturning(() => new Response("<html>too big</html>", { status: 413 }));
  const error = await call("me").catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "payload_too_large", status: 413 });
});

test("responses that do not match the contract are rejected", async () => {
  const { call } = clientReturning(() => json({ id: "u1", email: "not-an-email" }));
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  const error = await call("me").catch((e: unknown) => e);
  quiet.mockRestore();
  expect(error).toMatchObject({ code: "invalid_response" });
});

test("a failed connection is a network error", async () => {
  const call = createApiClient({
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  const error = await call("me").catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "network", status: null });
});

test("empty routes resolve to undefined and file routes carry the download name", async () => {
  const empty = clientReturning(() => new Response(null, { status: 204 }));
  expect(await empty.call("deleteVideo", { params: { id: "v1" } })).toBeUndefined();

  const file = clientReturning(
    () =>
      new Response("WEBVTT", {
        headers: {
          "Content-Disposition": `attachment; filename="export.vtt"; filename*=UTF-8''${encodeURIComponent("讲座.vtt")}`,
        },
      }),
  );
  const result = await file.call("exportVideo", { params: { id: "v1" }, query: { format: "vtt" } });
  expect(file.seen[0]?.url).toBe("http://verbatim.test/api/videos/v1/export?format=vtt");
  expect(result.filename).toBe("讲座.vtt");
  expect(await result.blob.text()).toBe("WEBVTT");
});

// ---------------------------------------------------------------- the server restarting (a release)

/** Answers 502 (the proxy, while the API restarts) `times` times, then `then`. */
const restartingFor = (times: number, then: () => Response) => {
  let left = times;
  return () =>
    left-- > 0 ? new Response("<html>502 Bad Gateway</html>", { status: 502 }) : then();
};

test("while the server restarts a read is sent again until it is back", async () => {
  const read = clientReturning(
    restartingFor(2, () => json({ id: "u1", email: "a@verbatim.test", name: "A", role: "member" })),
  );
  expect((await read.call("me")).name).toBe("A");
  expect(read.seen).toHaveLength(3);
});

test("so is a write the server does not do twice: a link, notes written again", async () => {
  // A link it already has is answered with its video; notes being written are not started again.
  const link = clientReturning(restartingFor(1, () => json({ video, reused: false })));
  const sent = await link.call("createVideo", { body: { kind: "url", url: "https://e.com/x" } });
  expect(sent.reused).toBe(false);
  expect(link.seen.map((s) => s.init.method)).toEqual(["POST", "POST"]);

  const notes = clientReturning(restartingFor(1, () => json(video)));
  await notes.call("regenerateNotes", { params: { id: "v1" } });
  expect(notes.seen).toHaveLength(2);
});

test("any other write is not sent again: the 502 may have come after it was done", async () => {
  // Cut off part-way (a restart stops what still runs after 20 s), it may have been done: sent
  // again it would be done twice, or fail for having been done.
  const writes = [
    (call: ReturnType<typeof clientReturning>["call"]) =>
      call("createVideo", { body: { kind: "upload", uploadId: "u1" } }),
    (call: ReturnType<typeof clientReturning>["call"]) =>
      call("retryVideo", { params: { id: "v1" } }),
    (call: ReturnType<typeof clientReturning>["call"]) =>
      call("deleteVideo", { params: { id: "v1" } }),
    (call: ReturnType<typeof clientReturning>["call"]) =>
      call("updateNotes", { params: { id: "v1" }, body: { markdown: "笔记", baseRevision: 1 } }),
  ];
  for (const write of writes) {
    const { call, seen } = clientReturning(restartingFor(1, () => json(video)));
    const error = await write(call).catch((e: unknown) => e);
    // Said as the server restarting, for the person to try again; not as given up on.
    expect(error).toMatchObject({ code: "network", status: 502, timedOut: false });
    expect(seen).toHaveLength(1);
  }
});

test("a server still restarting after the waits is given up on, as not reached", async () => {
  const { call, seen } = clientReturning(() => new Response("", { status: 503 }));
  const error = await call("me").catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "network", status: 503, timedOut: true });
  // The first try and one after each wait.
  expect(seen).toHaveLength(4);
});

test("a 504 may come after the work was done: a write is not sent twice", async () => {
  const { call, seen } = clientReturning(() => new Response("Gateway Timeout", { status: 504 }));
  const error = await call("createVideo", { body: { kind: "url", url: "https://e.com/x" } }).catch(
    (e: unknown) => e,
  );
  expect(error).toMatchObject({ code: "network", status: 504, timedOut: false });
  expect(seen).toHaveLength(1);
});

test("an upload's bytes are not sent again by the client: its card offers 重试", async () => {
  const { call, seen } = clientReturning(() => new Response("", { status: 502 }));
  const error = await call("putUpload", { params: { id: "u1" }, body: new Blob(["x"]) }).catch(
    (e: unknown) => e,
  );
  expect(error).toMatchObject({ code: "network", status: 502 });
  expect(seen).toHaveLength(1);
});

test("a caller that gives up while the client waits for the server stops it there", async () => {
  const { call, seen } = clientReturning(() => new Response("", { status: 502 }), [60_000]);
  const stop = new AbortController();
  const asked = call("me", {}, { signal: stop.signal }).catch((e: unknown) => e);
  await Bun.sleep(5);
  stop.abort();
  expect(await asked).toMatchObject({ name: "AbortError" });
  expect(seen).toHaveLength(1);
});

// ---------------------------------------------------------------- nothing waits forever

const me = { id: "u1", email: "a@verbatim.test", name: "A", role: "member" };
/** Reads get 20 ms to start answering and 40 ms more to finish; writes 200 ms. */
const patience = { read: { answer: 20, body: 40 }, write: { answer: 200, body: 200 } };
/** A server that takes `ms` to answer, and whether its request was told to stop. */
function slowServer(ms: number, answer: () => Response = () => json(me)) {
  const state = { stopped: false };
  const call = createApiClient({
    patience,
    fetch: (_url, init) =>
      new Promise<Response>((resolve) => {
        init.signal?.addEventListener("abort", () => {
          state.stopped = true;
        });
        if (Number.isFinite(ms)) setTimeout(() => resolve(answer()), ms);
      }),
  });
  return { call, state };
}

test("a read the server never answers is given up on and counts as not reached", async () => {
  const { call, state } = slowServer(Number.POSITIVE_INFINITY);
  const started = performance.now();
  const error = await call("me").catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "network", status: null, timedOut: true });
  expect(performance.now() - started).toBeLessThan(150);
  // The request itself is stopped, not left hanging behind the page's back.
  expect(state.stopped).toBe(true);
});

test("an answer in time is not disturbed, and a write is given longer than a read", async () => {
  expect((await slowServer(5).call("me")).name).toBe("A");
  // 60 ms is too long for a read…
  expect(
    await slowServer(60)
      .call("me")
      .catch((e: unknown) => e),
  ).toMatchObject({ timedOut: true });
  // …and fine for a write, where the server may be doing real work first.
  const created = await slowServer(60, () => json({ video, reused: false })).call("createVideo", {
    body: { kind: "url", url: "https://example.com/a.mp3" },
  });
  expect(created.reused).toBe(false);
});

test("an answer that starts and then stops arriving is given up on too", async () => {
  const call = createApiClient({
    patience,
    // Headers at once, then a body that never ends.
    fetch: async () => new Response(new ReadableStream({ start() {} })),
  });
  const error = await call("me").catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "network", timedOut: true });
});

test("an early answer that never comes is limited like any other read", async () => {
  const call = createApiClient({
    patience,
    early: () => new Promise<Response>(() => undefined),
    fetch: async () => json(me),
  });
  expect(await call("me").catch((e: unknown) => e)).toMatchObject({
    code: "network",
    timedOut: true,
  });
});

test("uploading a file's bytes may take as long as it takes", async () => {
  // Longer than any limit in force here (writes get 200 ms).
  const { call } = slowServer(300, () => new Response(null, { status: 204 }));
  const sent = await call("putUpload", { params: { id: "up1" }, body: new Blob(["bytes"]) });
  expect(sent).toBeUndefined();
});

test("the caller giving up is a cancel, not a failure to reach the server", async () => {
  const { call, state } = slowServer(Number.POSITIVE_INFINITY);
  const controller = new AbortController();
  const pending = call("me", {}, { signal: controller.signal }).catch((e: unknown) => e);
  controller.abort();
  const error = await pending;
  expect(error).toBeInstanceOf(DOMException);
  expect(error).toMatchObject({ name: "AbortError" });
  expect(state.stopped).toBe(true);
});
