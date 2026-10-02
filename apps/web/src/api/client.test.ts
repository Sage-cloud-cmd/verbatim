import { expect, spyOn, test } from "bun:test";
import { ApiError, createApiClient, routeUrl } from "./client";

type Seen = { url: string; init: RequestInit };

function clientReturning(response: () => Response) {
  const seen: Seen[] = [];
  const call = createApiClient({
    baseUrl: "http://verbatim.test",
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

test("a proxy answering 502/503/504 for an unreachable API counts as a network failure", async () => {
  const { call } = clientReturning(() => new Response("Bad Gateway", { status: 502 }));
  const error = await call("me").catch((e: unknown) => e);
  expect(error).toMatchObject({ code: "network", status: 502 });
});
