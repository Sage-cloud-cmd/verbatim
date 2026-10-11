import { describe, expect, test } from "bun:test";
import { createApi, IMPORT_TIMEOUT_MS, READ_TIMEOUT_MS, SETTINGS_CHANGED } from "./api";
import { normalizeServerOrigin } from "./origin";
import type { Settings } from "./settings";

const video = {
  id: "v1",
  title: "视频",
  platform: "bilibili",
  sourceUrl: "https://www.bilibili.com/video/BV1GJ411x7h7",
  durationMs: 1000,
  createdAt: "2026-09-01T08:00:00.000Z",
  coverUrl: null,
  transcript: { state: "ready" },
  notes: { state: "unconfigured" },
};

test("a response that arrives after the token or server changed is thrown away", async () => {
  let settings: Settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
  const switchTo = [
    { serverOrigin: "https://a.example.com", token: "token-bbbbbbbb" },
    { serverOrigin: "https://b.example.com", token: "token-aaaaaaaa" },
  ];
  for (const next of switchTo) {
    settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
    const api = createApi({
      readSettings: async () => settings,
      fetch: async () => {
        settings = next;
        return Response.json({ video });
      },
    });
    expect(await api.lookup("https://www.bilibili.com/video/BV1GJ411x7h7")).toEqual({
      ok: false,
      message: SETTINGS_CHANGED,
    });
  }
});

test("with unchanged settings the same response is used", async () => {
  const settings: Settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
  let seen: { url: string; auth: string | null } | undefined;
  const api = createApi({
    readSettings: async () => settings,
    fetch: async (url, init) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return Response.json({ video });
    },
  });
  const result = await api.lookup("https://www.bilibili.com/video/BV1GJ411x7h7");
  expect(result.ok).toBe(true);
  expect(seen).toEqual({
    url: "https://a.example.com/api/imports/lookup?pageUrl=https%3A%2F%2Fwww.bilibili.com%2Fvideo%2FBV1GJ411x7h7",
    auth: "Bearer token-aaaaaaaa",
  });
});

test("tokens only go to https servers, or plain http on this computer", () => {
  expect(normalizeServerOrigin("https://verbatim.example.com/some/page")).toBe(
    "https://verbatim.example.com",
  );
  expect(normalizeServerOrigin("http://localhost:5320")).toBe("http://localhost:5320");
  expect(normalizeServerOrigin("http://verbatim.example.com")).toBeNull();
  expect(normalizeServerOrigin("http://192.168.1.2:5320")).toBeNull();
  expect(normalizeServerOrigin("https://user:pass@verbatim.example.com")).toBeNull();
  expect(normalizeServerOrigin("javascript:alert(1)")).toBeNull();
});

test("a refusal shows the server's reason; internal errors and bare codes keep the extension's wording", async () => {
  const settings: Settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
  const refusing = (code: string, message: string, status = 409) =>
    createApi({
      readSettings: async () => settings,
      fetch: async () => Response.json({ error: { code, message } }, { status }),
    });
  expect(await refusing("conflict", "请先在设置里配置写笔记的模型").regenerateNotes("v1")).toEqual({
    ok: false,
    message: "请先在设置里配置写笔记的模型",
    code: "conflict",
  });
  // The reported dead end: an expired audio address read as "Verbatim 不支持这个页面".
  const expired = await refusing(
    "unsupported_source",
    "音频地址已失效，请刷新视频页面后再试",
    422,
  ).createImport({ kind: "link", pageUrl: "https://www.douyin.com/video/7400000000000000001" });
  expect(expired.ok || expired.message).toBe("音频地址已失效，请刷新视频页面后再试");
  const internal = await refusing("internal", "SQLITE_BUSY at /srv/app.db").retryVideo("v1");
  expect(internal.ok || internal.message).toBe("Verbatim 服务器出错了，请稍后再试。");
  // A refusal without a reason carries its code as the message: never shown.
  const bare = await refusing("conflict", "conflict").retryVideo("v1");
  expect(bare.ok || bare.message).toBe("视频当前的状态不允许这个操作，稍后再试。");
});

/** Timers that fire when the test says so. */
function manualTimers() {
  const timers = new Map<number, { ms: number; run: () => void }>();
  let next = 1;
  return {
    setTimeout: (run: () => void, ms: number) => {
      timers.set(next, { ms, run });
      return next++;
    },
    clearTimeout: (handle: unknown) => void timers.delete(handle as number),
    pending: () => [...timers.values()].map((timer) => timer.ms),
    fire: () => {
      for (const [id, timer] of [...timers]) {
        timers.delete(id);
        timer.run();
      }
    },
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const paired: Settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };

/** A fetch that never answers until its signal aborts, like a stalled connection. */
function stalled(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
}

test("a request that gets no answer ends at its deadline, as a slow connection worth retrying", async () => {
  const timers = manualTimers();
  const api = createApi({ readSettings: async () => paired, fetch: stalled, ...timers });
  let answer: unknown = "pending";
  void api.lookup("https://www.bilibili.com/video/BV1GJ411x7h7").then((result) => {
    answer = result;
  });
  await settled();
  expect(answer).toBe("pending");
  expect(timers.pending()).toEqual([READ_TIMEOUT_MS]);
  timers.fire();
  await settled();
  expect(answer).toMatchObject({ ok: false, transient: "slow" });
});

test("the deadline also covers an answer that stalls halfway through its body", async () => {
  const timers = manualTimers();
  const api = createApi({
    readSettings: async () => paired,
    fetch: async (_url, init) =>
      ({
        ok: true,
        status: 200,
        text: () =>
          new Promise((_, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      }) as unknown as Response,
    ...timers,
  });
  const pending = api.getNotes("v1");
  await settled();
  timers.fire();
  expect(await pending).toMatchObject({ ok: false, transient: "slow" });
});

test("an import gets far longer than a read: the server may still download inside the request", async () => {
  const timers = manualTimers();
  const api = createApi({ readSettings: async () => paired, fetch: stalled, ...timers });
  void api.createImport({
    kind: "media",
    pageUrl: "https://www.douyin.com/video/7400000000000000001",
    title: "视频",
    mediaUrl: "https://v26-web.douyinvod.com/abc/media-audio-und-mp4a/",
  });
  await settled();
  expect(timers.pending()).toEqual([IMPORT_TIMEOUT_MS.media]);
  expect(IMPORT_TIMEOUT_MS.media).toBeGreaterThanOrEqual(600_000);
});

test("a request nobody wants any more is aborted; an unreachable server is worth retrying", async () => {
  const timers = manualTimers();
  let aborted = false;
  const api = createApi({
    readSettings: async () => paired,
    fetch: (url, init) => {
      init.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return stalled(url, init);
    },
    ...timers,
  });
  const dropped = new AbortController();
  const pending = api.getVideo("v1", dropped.signal);
  await settled();
  dropped.abort();
  const result = await pending;
  expect(aborted).toBe(true);
  expect(result).toMatchObject({ ok: false });
  expect(result.ok || result.transient).toBeUndefined();
  // Nothing is left ticking once a request is over.
  expect(timers.pending()).toEqual([]);

  const down = createApi({
    readSettings: async () => paired,
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  expect(await down.getVideo("v1")).toMatchObject({ ok: false, transient: "unreachable" });
  // The proxy answering for a server that is restarting: gone in a moment, unlike a real refusal.
  const restarting = createApi({
    readSettings: async () => paired,
    fetch: async () => new Response("<html>502 Bad Gateway</html>", { status: 502 }),
  });
  expect(await restarting.getVideo("v1")).toMatchObject({ ok: false, transient: "unreachable" });
  const refused = createApi({
    readSettings: async () => paired,
    fetch: async () => new Response("<html>403</html>", { status: 403 }),
  });
  expect((await refused.getVideo("v1")).ok || "transient" in (await refused.getVideo("v1"))).toBe(
    false,
  );
});

describe("reading a transcript", () => {
  const segment = (index: number) => ({
    index,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    text: `第 ${index} 句`,
  });
  /** A server holding `count` segments at `revision`; `maxLimit` is the largest page it accepts. */
  function server(count: number, revision: number, maxLimit = 10_000) {
    const requests: string[] = [];
    const api = createApi({
      readSettings: async () => paired,
      fetch: async (url) => {
        const query = new URL(url).searchParams;
        requests.push(query.toString());
        const limit = Number(query.get("limit"));
        if (limit > maxLimit) {
          return Response.json(
            { error: { code: "validation_failed", message: "请求参数不合法：query.limit" } },
            { status: 400 },
          );
        }
        const expected = query.get("expectedRevision");
        if (expected !== null && Number(expected) !== revision) {
          return Response.json(
            { error: { code: "conflict", message: "conflict" } },
            { status: 409 },
          );
        }
        const from = Number(query.get("cursor") ?? 0);
        const end = Math.min(count, from + limit);
        return Response.json({
          segments: Array.from({ length: end - from }, (_, i) => segment(from + i)),
          totalSegments: count,
          revision,
          nextCursor: end < count ? String(end) : null,
        });
      },
    });
    return { api, requests };
  }

  test("the whole transcript comes in one request that names its revision", async () => {
    const { api, requests } = server(4_500, 3);
    const result = await api.readTranscript("v1", 3);
    expect(result.ok && result.value.segments).toHaveLength(4_500);
    expect(result.ok && result.value.revision).toBe(3);
    expect(requests).toEqual(["limit=10000&expectedRevision=3"]);
  });

  test("when the transcript has moved on from the revision asked for, the caller is told so", async () => {
    // Not papered over with a read that names no revision: the panel reads the video's record
    // again and asks by the revision it names, which is the answer a browser may keep.
    const { api, requests } = server(10, 4);
    const result = await api.readTranscript("v1", 3);
    expect(result).toMatchObject({ ok: false, code: "conflict" });
    expect(requests).toEqual(["limit=10000&expectedRevision=3"]);
    // Without a revision to ask by, whatever is there is read, and its revision reported.
    const any = await api.readTranscript("v1", null);
    expect(any.ok && any.value.revision).toBe(4);
    expect(any.ok && any.value.segments).toHaveLength(10);
  });

  test("a transcript longer than one page is read to its end, every page from the same revision", async () => {
    const { api, requests } = server(12_000, 2);
    const result = await api.readTranscript("v1", null);
    expect(result.ok && result.value.segments.map((s) => s.index).at(-1)).toBe(11_999);
    expect(requests).toEqual(["limit=10000", "limit=10000&cursor=10000&expectedRevision=2"]);
  });

  test("a server from before the one-request transcript is read in its smaller pages", async () => {
    const { api, requests } = server(2_500, 1, 1_000);
    const result = await api.readTranscript("v1", 1);
    expect(result.ok && result.value.segments).toHaveLength(2_500);
    expect(requests.map((query) => new URLSearchParams(query).get("limit"))).toEqual([
      "10000",
      "1000",
      "1000",
      "1000",
    ]);
  });
});
