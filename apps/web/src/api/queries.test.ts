import { afterEach, expect, test } from "bun:test";
import { type InfiniteData, QueryClient, QueryObserver } from "@tanstack/react-query";
import type { SeriesDetail, SeriesSummary, VideoDetail, VideoSummary } from "@verbatim/contract";
import type { EarlyStore } from "./earlyScript";
import { videoItem } from "./items";
import {
  applySeriesSummary,
  fetchVideoAhead,
  keys,
  type ListPage,
  loadLibrary,
  loadVideoPage,
  meFromSignIn,
  transcriptQuery,
  videoQuery,
  whoIsSignedIn,
} from "./queries";

const realFetch = globalThis.fetch;
const globals = globalThis as { window?: unknown };
afterEach(() => {
  globalThis.fetch = realFetch;
  delete globals.window;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Answers every request with `answer(url)`; returns the URLs asked, in order. */
function serve(answer: (url: string) => Response | Promise<Response>) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: string) => {
    seen.push(input);
    return answer(input);
  }) as unknown as typeof fetch;
  return seen;
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const refused = () => json({ error: { code: "unauthorized", message: "请先登录" } }, 401);
const me = { id: "u1", email: "a@verbatim.test", name: "A", role: "member" };

test("a signed-out visitor is asked about once: the login page does not ask again", async () => {
  const seen = serve(refused);
  const client = newClient();
  // The app shell finds nobody signed in and sends the visitor to the login page, which looks too.
  expect(await whoIsSignedIn(client)).toBeNull();
  expect(await whoIsSignedIn(client)).toBeNull();
  expect(seen).toEqual(["/api/me"]);
});

test("after signing in the question is asked afresh", async () => {
  let signedIn = false;
  const seen = serve(() => (signedIn ? json(me) : refused()));
  const client = newClient();
  expect(await whoIsSignedIn(client)).toBeNull();
  signedIn = true;
  client.clear();
  expect(await whoIsSignedIn(client)).toMatchObject({ id: "u1" });
  // Known now: opening further pages does not ask again.
  expect(await whoIsSignedIn(client)).toMatchObject({ id: "u1" });
  expect(seen.length).toBe(2);
});

test("not reaching the server is not the same as being signed out", async () => {
  serve(() => {
    throw new TypeError("Failed to fetch");
  });
  await expect(whoIsSignedIn(newClient())).rejects.toMatchObject({ code: "network" });
});

/** Better Auth's user in the answer to signing in, with the admin plugin's fields. */
const answered = (fields: Record<string, unknown>) => {
  const user = { id: "u1", email: "a@verbatim.test", name: "A", image: null, banned: false };
  return { ...user, ...fields } as typeof user;
};

test("the answer to signing in says who it is, by the server's rule for roles", () => {
  expect<unknown>(meFromSignIn(answered({ role: "admin" }))).toEqual({ ...me, role: "admin" });
  expect<unknown>(meFromSignIn(answered({ role: "member" }))).toEqual(me);
  // Any other role is a member's, as on the server.
  expect<unknown>(meFromSignIn(answered({ role: "user" }))).toEqual(me);
  // An answer that does not say the role, or not in the contract's shape: ask the server instead.
  expect(meFromSignIn(answered({}))).toBeNull();
  expect(meFromSignIn(answered({ email: "not an address", role: "admin" }))).toBeNull();
});

test("whoever signed in is let through at once, without asking who it is first", async () => {
  const seen = serve(() => json(me));
  const client = newClient();
  client.setQueryData(keys.me, meFromSignIn(answered({ role: "member" })));
  expect<unknown>(await whoIsSignedIn(client)).toEqual(me);
  expect(seen).toEqual([]);
});

// ---------------------------------------------------------------- opening a video

const listed: VideoSummary = {
  id: "v1",
  title: "讲座",
  platform: "upload",
  sourceUrl: null,
  durationMs: 60_000,
  createdAt: "2026-09-01T00:00:00.000Z",
  transcriptRevision: 7,
  transcript: { state: "ready" },
  notes: { state: "ready", edited: false, stale: false },
  coverUrl: null,
};

/** A client whose library list already holds `video`, as after looking at the library. */
function clientHolding(video: VideoSummary) {
  const client = newClient();
  client.setQueryData<InfiniteData<ListPage>>(keys.videoList(undefined, "newest"), {
    pages: [{ items: [videoItem(video)], nextCursor: null, total: 1, sort: "newest" }],
    pageParams: [undefined],
  });
  return client;
}

const segment = { index: 0, startMs: 0, endMs: 900, text: "你好" };
const transcriptPage = (revision: number | null, nextCursor: string | null = null) =>
  json({ segments: revision === null ? [] : [segment], totalSegments: 1, revision, nextCursor });
const conflict = () => json({ error: { code: "conflict", message: "转录已经更新" } }, 409);

test("the transcript is read whole in one request, by the revision the list knows", async () => {
  const seen = serve(() => transcriptPage(7));
  const data = await clientHolding(listed).fetchQuery(transcriptQuery("v1"));
  expect(seen).toEqual(["/api/videos/v1/transcript?limit=10000&expectedRevision=7"]);
  expect(data).toEqual({ revision: 7, segments: [segment] });
});

test("with nothing known about the video the transcript is asked for without a revision", async () => {
  const seen = serve(() => transcriptPage(2));
  const data = await newClient().fetchQuery(transcriptQuery("v1"));
  expect(seen).toEqual(["/api/videos/v1/transcript?limit=10000"]);
  expect(data.revision).toBe(2);
});

test("when the server has moved on from the revision asked for, the current one is read", async () => {
  const seen = serve((url) =>
    url.includes("expectedRevision=7") ? conflict() : transcriptPage(8),
  );
  const data = await clientHolding(listed).fetchQuery(transcriptQuery("v1"));
  expect(seen).toEqual([
    "/api/videos/v1/transcript?limit=10000&expectedRevision=7",
    "/api/videos/v1/transcript?limit=10000",
  ]);
  expect(data.revision).toBe(8);
});

test("a transcript too long for one answer is followed to its end, in the same revision", async () => {
  const seen = serve((url) => transcriptPage(7, url.includes("cursor=") ? null : "1"));
  const data = await clientHolding(listed).fetchQuery(transcriptQuery("v1"));
  expect(seen).toEqual([
    "/api/videos/v1/transcript?limit=10000&expectedRevision=7",
    "/api/videos/v1/transcript?limit=10000&expectedRevision=7&cursor=1",
  ]);
  expect(data.segments.length).toBe(2);
});

/**
 * The video's page opened from its address: the inline script asked for the whole transcript
 * (without a revision, which it cannot know) while the app was still loading.
 */
function openedFromAddress(answer: Response) {
  const store: EarlyStore = {
    at: Date.now(),
    requests: { "/api/videos/v1/transcript?limit=10000": Promise.resolve(answer) },
  };
  globals.window = { __verbatimEarly: store };
}

test("a reload of a video whose revision is known reads the transcript asked for early, once", async () => {
  openedFromAddress(transcriptPage(7));
  const seen = serve(() => transcriptPage(7));
  // What the browser kept from last time says revision 7.
  const data = await clientHolding(listed).fetchQuery(transcriptQuery("v1"));
  expect(seen).toEqual([]);
  expect(data).toEqual({ revision: 7, segments: [segment] });
});

test("the early answer is the latest: a newer revision than the one known is read as it is", async () => {
  openedFromAddress(transcriptPage(8));
  const seen = serve(() => transcriptPage(8));
  const data = await clientHolding(listed).fetchQuery(transcriptQuery("v1"));
  expect(seen).toEqual([]);
  expect(data.revision).toBe(8);
});

test("an early answer that did not work out leaves the transcript to be asked for by revision", async () => {
  openedFromAddress(json({ error: { code: "internal", message: "出错了" } }, 500));
  const seen = serve(() => transcriptPage(7));
  const data = await clientHolding(listed).fetchQuery(transcriptQuery("v1"));
  expect(seen).toEqual(["/api/videos/v1/transcript?limit=10000&expectedRevision=7"]);
  expect(data.revision).toBe(7);
});

/** What `loadVideoPage` asks for, as paths under the video. */
async function pageAsks(client: QueryClient, opening: boolean): Promise<string[]> {
  const seen = serve(() => json({}, 500));
  loadVideoPage(client, "v1", opening);
  await Bun.sleep(0);
  return seen.map((url) => url.replace("/api/videos/v1", "") || "/").toSorted();
}

test("opening a video starts the video, its notes and its transcript together", async () => {
  expect(await pageAsks(clientHolding(listed), true)).toEqual([
    "/",
    "/notes",
    "/transcript?limit=10000&expectedRevision=7",
  ]);
  // Opened from its address: everything is asked for, the transcript without a revision.
  expect(await pageAsks(newClient(), true)).toEqual(["/", "/notes", "/transcript?limit=10000"]);
});

test("a video with nothing to read yet is opened without asking for notes or a transcript", async () => {
  const waiting: VideoSummary = {
    ...listed,
    transcriptRevision: null,
    transcript: { state: "queued", position: 1 },
    notes: { state: "waiting" },
  };
  expect(await pageAsks(clientHolding(waiting), true)).toEqual(["/"]);
});

test("resting on a link fetches ahead only what the browser will keep", async () => {
  expect(await pageAsks(clientHolding(listed), false)).toEqual([
    "/",
    "/notes",
    "/transcript?limit=10000&expectedRevision=7",
  ]);
  // Nothing known (a search hit outside the loaded pages): only the video itself.
  expect(await pageAsks(newClient(), false)).toEqual(["/"]);
});

/**
 * A server that never answers, as on a slow line: every request waits. What was asked, by path
 * under /api/videos, and which of those the page gave up on.
 */
function slowServer() {
  const asked: { path: string; dropped: boolean }[] = [];
  globalThis.fetch = ((input: string, init: RequestInit = {}) => {
    const request = {
      path: input.replace("/api/videos/", "").replace(/\?.*$/, ""),
      dropped: false,
    };
    asked.push(request);
    return new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => {
        request.dropped = true;
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  }) as unknown as typeof fetch;
  return {
    /** The paths still on their way. */
    waiting: () => asked.filter((r) => !r.dropped).map((r) => r.path),
    dropped: () => asked.filter((r) => r.dropped).map((r) => r.path),
  };
}

/** A library list holding these videos, all with notes and a transcript to read. */
function libraryOf(...ids: string[]) {
  const client = newClient();
  client.setQueryData<InfiniteData<ListPage>>(keys.videoList(undefined, "newest"), {
    pages: [
      {
        items: ids.map((id) => videoItem({ ...listed, id })),
        nextCursor: null,
        total: 1,
        sort: "newest",
      },
    ],
    pageParams: [undefined],
  });
  return client;
}

test("a pointer drawn across the cards leaves at most two videos being fetched ahead", async () => {
  const server = slowServer();
  const client = libraryOf("a", "b", "c");
  fetchVideoAhead(client, "a");
  fetchVideoAhead(client, "b");
  await Bun.sleep(0);
  expect(server.dropped()).toEqual([]);
  // A third: the first one pointed at gives way, the last two go on.
  fetchVideoAhead(client, "c");
  await Bun.sleep(0);
  expect(server.dropped().toSorted()).toEqual(["a", "a/notes", "a/transcript"]);
  expect(server.waiting().toSorted()).toEqual([
    "b",
    "b/notes",
    "b/transcript",
    "c",
    "c/notes",
    "c/transcript",
  ]);
});

test("pointing at a card again keeps its place; an open page keeps what it reads", async () => {
  const server = slowServer();
  const client = libraryOf("a", "b", "c", "d");
  // The page of `a` is open (something reads its video).
  const reading = new QueryObserver(client, videoQuery("a")).subscribe(() => undefined);
  fetchVideoAhead(client, "a");
  fetchVideoAhead(client, "b");
  // Back on `b`: still two, nothing given up.
  fetchVideoAhead(client, "b");
  await Bun.sleep(0);
  expect(server.dropped()).toEqual([]);
  fetchVideoAhead(client, "c");
  await Bun.sleep(0);
  // `a` gives way, but not the video its open page reads.
  expect(server.dropped().toSorted()).toEqual(["a/notes", "a/transcript"]);
  reading();
});

// ---------------------------------------------------------------- getting the library ready

test("the library's list, counts and limits are asked for together, and only what is not held", async () => {
  const seen = serve(() => json({}, 500));
  const fresh = newClient();
  loadLibrary(fresh, "failed", "oldest");
  await Bun.sleep(0);
  expect(seen.toSorted()).toEqual([
    "/api/library/categories",
    "/api/library/items?limit=24&category=failed&sort=oldest",
    "/api/limits",
  ]);

  // Coming back to a library that is held: nothing is fetched ahead of the page itself.
  seen.length = 0;
  const held = clientHolding(listed);
  held.setQueryData(keys.categories, { total: 1, active: 0, failed: 0, untagged: 1, tags: [] });
  held.setQueryData(keys.limits, {
    maxUploadBytes: 1,
    maxDurationMs: 1,
    maxActiveJobsPerUser: 3,
    mediaRetentionDays: 30,
  });
  loadLibrary(held, undefined, "newest");
  // Another category of the same library: only its list is missing.
  loadLibrary(held, "active", "newest");
  await Bun.sleep(0);
  expect(seen).toEqual(["/api/library/items?limit=24&category=active&sort=newest"]);
});

// ---------------------------------------------------------------- renaming a series

test("a series' new name shows at once on its page, its card, and its parts' trails", () => {
  const before: SeriesSummary = {
    id: "s1",
    title: "AI agent + Codex",
    sourceTitle: "AI agent + Codex：自动化生成视频全流程实战分享！",
    titleEdited: false,
    platform: "bilibili",
    sourceUrl: null,
    partsTotal: 2,
    parts: { inLibrary: 2, ready: 1, active: 0, failed: 1 },
    durationMs: null,
    coverUrl: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
  };
  const ref = { id: "s1", title: before.title, index: 1, total: 2 };
  const part: VideoSummary = { ...listed, id: "v2", series: ref };
  const other: VideoSummary = { ...listed, id: "v3", series: { ...ref, id: "s2" } };
  const client = newClient();
  client.setQueryData<InfiniteData<ListPage>>(keys.videoList(undefined, "newest"), {
    pages: [
      {
        items: [{ kind: "series", series: before }, videoItem(other)],
        nextCursor: null,
        total: 2,
        sort: "newest",
      },
    ],
    pageParams: [undefined],
  });
  client.setQueryData<InfiniteData<ListPage>>(keys.videoList("failed", "newest"), {
    pages: [{ items: [videoItem(part)], nextCursor: null, total: 1, sort: "newest" }],
    pageParams: [undefined],
  });
  client.setQueryData(keys.series("s1"), {
    series: before,
    parts: [{ index: 1, video: part, notes: null }],
  } as unknown as SeriesDetail);
  client.setQueryData(keys.video("v2"), { ...part } as VideoDetail);
  client.setQueryData(keys.video("v3"), { ...other } as VideoDetail);

  applySeriesSummary(client, { ...before, title: "我的 Codex 课", titleEdited: true });

  const series = client.getQueryData<SeriesDetail>(keys.series("s1"));
  expect(series?.series.title).toBe("我的 Codex 课");
  expect(series?.parts[0]?.video.series?.title).toBe("我的 Codex 课");
  const all = client.getQueryData<InfiniteData<ListPage>>(keys.videoList(undefined, "newest"));
  const card = all?.pages[0]?.items[0];
  expect(card?.kind === "series" && card.series.title).toBe("我的 Codex 课");
  const failed = client.getQueryData<InfiniteData<ListPage>>(keys.videoList("failed", "newest"));
  const single = failed?.pages[0]?.items[0];
  expect(single?.kind === "video" && single.video.series?.title).toBe("我的 Codex 课");
  expect(client.getQueryData<VideoDetail>(keys.video("v2"))?.series?.title).toBe("我的 Codex 课");
  // Another series' part keeps its own.
  expect(client.getQueryData<VideoDetail>(keys.video("v3"))?.series?.title).toBe(
    "AI agent + Codex",
  );
});
