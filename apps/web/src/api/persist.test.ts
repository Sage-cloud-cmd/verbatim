// What the browser keeps of the page between visits, run against the mock API: every query here
// is the app's own, answered by the mock through the contract, so what is kept and put back has
// the shapes the pages really hold.
import { afterEach, expect, test } from "bun:test";
import { type InfiniteData, InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import type { LibraryCategory, LibrarySort, Limits, VideoDetail } from "@verbatim/contract";
import { createMockApp } from "../../mock/app";
import { seedUsers } from "../../mock/fixtures";
import { videosOf } from "./items";
import { keepQueries, loadKept, type Shelf, type Snapshot } from "./persist";
import {
  categoriesQuery,
  forgetWhoIsSignedIn,
  keys,
  type ListPage,
  limitsQuery,
  meQuery,
  notesQuery,
  providersQuery,
  type TranscriptData,
  tokensQuery,
  transcriptQuery,
  usersQuery,
  videoQuery,
  videosQuery,
  whoIsSignedIn,
} from "./queries";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const DAY = 24 * 3_600_000;
/** Lets what was started without being waited for (the keeper's own writes) finish. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A server (the mock) and a browser's cookie for it; `fetch` goes there from now on. */
function server() {
  const app = createMockApp();
  let cookie = "";
  const asked: string[] = [];
  let reachable = true;
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    asked.push(input);
    if (!reachable) throw new TypeError("Failed to fetch");
    const headers = { ...(init.headers as Record<string, string>), cookie };
    return app.fetch(new Request(`http://mock.test${input}`, { ...init, headers }));
  }) as unknown as typeof fetch;
  return {
    asked,
    async signIn(role: "admin" | "member") {
      const user = seedUsers().find((u) => u.role === role && !u.disabled);
      const answer = await app.fetch(
        new Request("http://mock.test/api/auth/sign-in/email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: user?.email, password: user?.password }),
        }),
      );
      cookie = (answer.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      return user?.id ?? "";
    },
    /** The server forgets the session: every request from now on is refused. */
    endSession() {
      cookie = "";
    },
    unplug() {
      reachable = false;
    },
  };
}

/** A shelf in memory that copies in and out, as a browser's storage does. */
function memoryShelf() {
  let lying: unknown;
  let writes = 0;
  const shelf: Shelf = {
    read: async () => structuredClone(lying),
    async update(change) {
      const next = change(structuredClone(lying));
      if (next !== undefined) writes++;
      if (next === null) lying = undefined;
      else if (next !== undefined) lying = structuredClone(next);
    },
  };
  return {
    shelf,
    lying: () => lying as Snapshot | undefined,
    /** How many times something was written or taken away. */
    writes: () => writes,
    put(value: unknown) {
      lying = value;
    },
  };
}

/** A tab: its own queries, kept on `shelf`. */
function tab(shelf: Shelf | null, now: () => number = Date.now) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const others: string[] = [];
  const keeper = keepQueries(client, shelf, { onOtherPerson: () => others.push("other"), now });
  return { client, keeper, others };
}

const list = videosQuery(undefined, "newest");

let changes = 0;
/** Something the page shows changes, as it does all the time (here: one of the limits). */
function change(client: QueryClient) {
  client.setQueryData<Limits>(keys.limits, (old) =>
    old ? { ...old, maxDurationMs: old.maxDurationMs + ++changes } : old,
  );
}

/** Opens the library and one video with notes, as a visit would; the video's id. */
async function visit(client: QueryClient): Promise<string> {
  await client.fetchQuery(meQuery);
  await Promise.all([
    client.fetchQuery(limitsQuery),
    client.fetchQuery(categoriesQuery),
    client.fetchInfiniteQuery({ ...list, pages: 2 }),
  ]);
  const pages = client.getQueryData(list.queryKey)?.pages ?? [];
  const withNotes = videosOf(pages.flatMap((p) => p.items)).find((v) => v.notes.state === "ready");
  if (!withNotes) throw new Error("the mock has no video with notes on its first pages");
  await Promise.all([
    client.fetchQuery(videoQuery(withNotes.id)),
    client.fetchQuery(notesQuery(withNotes.id)),
  ]);
  await settled();
  return withNotes.id;
}

/** A visit by `role` in a first tab, written to the shelf. `now`: the keeper's clock. */
async function visited(role: "admin" | "member" = "admin", now: () => number = Date.now) {
  const world = server();
  const owner = await world.signIn(role);
  const store = memoryShelf();
  const first = tab(store.shelf, now);
  const videoId = await visit(first.client);
  await first.keeper.flush();
  return { world, owner, store, first, videoId };
}

test("the next visit opens on what the last one showed, and asks for all of it again", async () => {
  const { world, owner, store, first, videoId } = await visited();
  const before = first.client;
  expect(before.getQueryData(list.queryKey)?.pages).toHaveLength(2);

  const next = tab(store.shelf);
  const kept = await loadKept(store.shelf);
  expect(kept?.owner).toBe(owner);
  world.asked.length = 0;
  if (kept) next.keeper.restore(kept);
  const after = next.client;

  for (const key of [keys.me, keys.limits, keys.categories, keys.video(videoId)]) {
    expect([key, after.getQueryData(key)]).toEqual([key, before.getQueryData(key)]);
  }
  const notes: unknown = before.getQueryData(keys.notes(videoId));
  expect(notes).toMatchObject({ markdown: expect.any(String) });
  expect<unknown>(after.getQueryData(keys.notes(videoId))).toEqual(notes);
  // The list comes back with both pages that were loaded, each asked for by the cursor the page
  // before it ended with: going on with 加载更多, or refreshing, continues where it stood.
  const shown = before.getQueryData(list.queryKey);
  expect(shown?.pages[0]?.items.length).toBeGreaterThan(0);
  expect(shown?.pages[0]?.nextCursor).toEqual(expect.any(String));
  expect<unknown>(after.getQueryData(list.queryKey)).toEqual({
    pages: shown?.pages,
    pageParams: [undefined, shown?.pages[0]?.nextCursor],
  });

  // Last known, not current: each one is out of date however recently it was fetched, with the
  // time it was really fetched at.
  for (const key of [keys.me, keys.limits, keys.categories, list.queryKey, keys.video(videoId)]) {
    const state = after.getQueryState(key);
    expect([key, state?.status, state?.isInvalidated]).toEqual([key, "success", true]);
    expect(state?.dataUpdatedAt).toBe(before.getQueryState(key)?.dataUpdatedAt ?? 0);
  }
  // Who is signed in is known without asking, so the first page is drawn at once.
  expect((await whoIsSignedIn(after))?.id).toBe(owner);
  expect(world.asked).toEqual([]);

  // Until the server has confirmed it, the page knows it is showing last time's.
  expect(next.keeper.unconfirmed()).toBe(true);
  await after.fetchQuery(meQuery);
  expect(next.keeper.unconfirmed()).toBe(false);
});

test("only what the first screens show is kept: no keys, no tokens, no admin lists, no transcripts", async () => {
  const { store, first, videoId } = await visited();
  await Promise.all([
    first.client.fetchQuery(providersQuery),
    first.client.fetchQuery(tokensQuery),
    first.client.fetchQuery(usersQuery),
    first.client.fetchQuery(transcriptQuery(videoId)),
  ]);
  expect(first.client.getQueryData(keys.providers)).toBeDefined();
  const transcript = first.client.getQueryData<TranscriptData>(keys.transcript(videoId));
  expect(transcript?.segments.length).toBeGreaterThan(0);
  first.client.setQueryData(keys.search("特征"), { hits: [] });
  await first.keeper.flush();

  const kinds = new Set(store.lying()?.queries.map((q) => q.kind));
  expect([...kinds].sort()).toEqual(["categories", "limits", "list", "me", "notes", "video"]);
  const next = tab(store.shelf);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  expect(next.client.getQueryCache().getAll()).toHaveLength(kept?.queries.length ?? -1);
  for (const key of [keys.providers, keys.tokens, keys.users, keys.transcript(videoId)]) {
    expect([key, next.client.getQueryData(key)]).toEqual([key, undefined]);
  }
});

/** A video like `video`, under another id, last fetched at `at`. */
function another(client: QueryClient, video: VideoDetail, id: string, at: number) {
  client.setQueryData(keys.video(id), { ...video, id }, { updatedAt: at });
}

/** The library showing the list in `category` and `sort`, as its page reads it, then another. */
function look(client: QueryClient, category: LibraryCategory | undefined, sort: LibrarySort) {
  const page = new InfiniteQueryObserver(client, {
    ...videosQuery(category, sort),
    enabled: false,
  });
  page.subscribe(() => undefined)();
}

/** Each kept list, with how many of its pages are kept. */
const keptLists = (snapshot: Snapshot | undefined) =>
  (snapshot?.queries ?? []).flatMap((q) =>
    q.kind === "list" ? `${q.category} ${q.sort} ${1 + (q.more?.length ?? 0)}` : [],
  );

/** Every held list changed at one moment, as when one of its videos changes (`patchLists`). */
function changeEveryList(client: QueryClient) {
  const moment = Date.now() + 3_600_000;
  client.setQueriesData({ queryKey: keys.videoLists }, (old) => old, { updatedAt: moment });
}

test("of many lists and videos, the ones looked at last are kept", async () => {
  let clock = Date.now();
  const { store, first, videoId } = await visited("admin", () => clock);
  const { client } = first;
  const video = client.getQueryData<VideoDetail>(keys.video(videoId));
  const page = client.getQueryData(list.queryKey);
  if (!video || !page) throw new Error("nothing was fetched");
  const t = Date.now() + 1_000;
  // Twenty videos opened one after the other (v19 last), every other one with notes.
  for (let i = 0; i < 20; i++) {
    another(client, video, `v${i}`, t + i);
    if (i % 2 === 0) client.setQueryData(keys.notes(`v${i}`), null, { updatedAt: t + i });
  }
  // Six more lists looked at, the hashtag ones last.
  for (const category of [undefined, "#数学"] as const) {
    for (const sort of ["oldest", "longest", "recent_transcript"] as const) {
      client.setQueryData(keys.videoList(category, sort), page);
      clock += 1_000;
      look(client, category, sort);
    }
  }
  await first.keeper.flush();

  const queries = store.lying()?.queries ?? [];
  const ids = (kind: string) => queries.flatMap((q) => (q.kind === kind && "id" in q ? q.id : []));
  expect(ids("video")).toEqual(["v19", "v18", "v17", "v16", "v15", "v14", "v13", "v12", "v11", "v10", "v9", "v8"]); // biome-ignore format: one row reads better
  // Notes stay with their video, and go with it.
  expect(ids("notes")).toEqual(["v18", "v16", "v14", "v12", "v10", "v8"]);
  // Each list with how many pages it keeps: the one looked at last all it had loaded (it is the
  // one a reload comes back to), the others their first.
  expect(keptLists(store.lying())).toEqual([
    "#数学 recent_transcript 2",
    "#数学 longest 1",
    "#数学 oldest 1",
    "null recent_transcript 1",
  ]);
});

test("the list looked at last keeps its pages, though every list changed at the same moment", async () => {
  let clock = Date.now();
  const { store, first } = await visited("admin", () => clock);
  const { client } = first;
  // The newest videos (two pages), then the oldest ones, scrolled down once.
  clock += 1_000;
  look(client, undefined, "newest");
  await client.fetchInfiniteQuery({ ...videosQuery(undefined, "oldest"), pages: 2 });
  clock += 1_000;
  look(client, undefined, "oldest");
  changeEveryList(client);
  await first.keeper.flush();
  expect(keptLists(store.lying())).toEqual(["null oldest 2", "null newest 1"]);
});

test("with four lists put back from last time, the next one looked at is kept too", async () => {
  let clock = Date.now();
  const { store, first } = await visited("admin", () => clock);
  for (const sort of ["newest", "oldest", "longest", "recent_transcript"] as const) {
    await first.client.fetchInfiniteQuery(videosQuery(undefined, sort));
    clock += 1_000;
    look(first.client, undefined, sort);
  }
  await first.keeper.flush();
  const before = ["null recent_transcript 1", "null longest 1", "null oldest 1", "null newest 1"];
  expect(keptLists(store.lying())).toEqual(before);

  const next = tab(store.shelf, () => clock);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  await next.client.fetchQuery(meQuery);
  // A fifth list, looked at in this visit; then a video changes in all five at once.
  await next.client.fetchInfiniteQuery(videosQuery("untagged", "newest"));
  clock += 1_000;
  look(next.client, "untagged", "newest");
  changeEveryList(next.client);
  await next.keeper.flush();
  expect(keptLists(store.lying())).toEqual(["untagged newest 1", ...before.slice(0, 3)]);
});

test("which list was looked at when is kept from one visit to the next", async () => {
  let clock = Date.now();
  const { store, first } = await visited("admin", () => clock);
  const page = first.client.getQueryData(list.queryKey);
  // Four lists looked at one after the other, the one looked at first holding the newest data.
  const sorts = ["newest", "oldest", "longest", "recent_transcript"] as const;
  const fetched = Date.now();
  sorts.forEach((sort, i) => {
    first.client.setQueryData(keys.videoList(undefined, sort), page, {
      updatedAt: fetched - i * 1_000,
    });
    clock += 1_000;
    look(first.client, undefined, sort);
  });
  await first.keeper.flush();

  const next = tab(store.shelf, () => clock);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  await next.client.fetchQuery(meQuery);
  await next.client.fetchInfiniteQuery(videosQuery("untagged", "newest"));
  clock += 1_000;
  look(next.client, "untagged", "newest");
  await next.keeper.flush();
  // The one looked at longest ago gives way, not the one whose data is oldest.
  expect(keptLists(store.lying())).toEqual([
    "untagged newest 1",
    "null recent_transcript 1",
    "null longest 1",
    "null oldest 1",
  ]);
});

/** `count` pages of a list, each leading on to the next, made from `first`. */
const chained = (first: ListPage, count: number) =>
  Array.from({ length: count }, (_, i) => ({ ...first, nextCursor: `page-${i + 1}` }));

test("a list scrolled far down keeps its first three pages: put back, it asks for three again", async () => {
  const { store, first } = await visited();
  const { client } = first;
  const firstPage = client.getQueryData(list.queryKey)?.pages[0];
  if (!firstPage) throw new Error("nothing was fetched");
  const pages = chained(firstPage, 27);
  client.setQueryData<InfiniteData<ListPage>>(list.queryKey, {
    pages,
    pageParams: [undefined, ...pages.slice(0, -1).map((p) => p.nextCursor)],
  });
  await first.keeper.flush();

  const kept = store.lying()?.queries.find((q) => q.kind === "list");
  expect(kept?.kind === "list" ? kept.more : null).toHaveLength(2);
  const next = tab(store.shelf);
  const restored = await loadKept(store.shelf);
  if (restored) next.keeper.restore(restored);
  const back = next.client.getQueryData<InfiniteData<ListPage>>(list.queryKey);
  // Each page held is asked for again when the list is opened: three requests, not twenty-seven.
  // The last of them still leads on, so 加载更多 picks up from there.
  expect(back?.pageParams).toEqual([undefined, "page-1", "page-2"]);
  expect(back?.pages.at(-1)?.nextCursor).toBe("page-3");
});

test("a library scrolled further than is kept is not one a reload would bring back as it was", async () => {
  let clock = Date.now();
  const { first } = await visited("admin", () => clock);
  const { client, keeper } = first;
  const firstPage = client.getQueryData(list.queryKey)?.pages[0];
  if (!firstPage) throw new Error("nothing was fetched");
  look(client, undefined, "newest");
  const hold = (count: number) => {
    const pages = chained(firstPage, count);
    client.setQueryData<InfiniteData<ListPage>>(list.queryKey, {
      pages,
      pageParams: [undefined, ...pages.slice(0, -1).map((p) => p.nextCursor)],
    });
  };
  hold(3);
  expect(keeper.keepsWhole()).toBe(true);
  hold(4);
  expect(keeper.keepsWhole()).toBe(false);
  // Gone on to another list, near its top: that is the one a reload would come back to.
  await client.fetchInfiniteQuery(videosQuery(undefined, "oldest"));
  clock += 1_000;
  look(client, undefined, "oldest");
  expect(keeper.keepsWhole()).toBe(true);
});

test("a list kept deeper by an earlier build comes back with three pages too", async () => {
  const { store } = await visited();
  const good = store.lying();
  if (!good) throw new Error("nothing was written");
  store.put({
    ...good,
    queries: good.queries.map((q) => {
      if (q.kind !== "list") return q;
      const head = { ...(q.data as ListPage), nextCursor: "page-0" };
      return { ...q, data: head, more: chained(head, 10) };
    }),
  });
  const next = tab(store.shelf);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  const back = next.client.getQueryData<InfiniteData<ListPage>>(list.queryKey);
  expect(back?.pageParams).toEqual([undefined, "page-0", "page-1"]);
});

test("a kept page that does not follow from the one before it is not put back", async () => {
  const { store } = await visited();
  const good = store.lying();
  if (!good) throw new Error("nothing was written");
  const broken = good.queries.map((q) => {
    if (q.kind !== "list") return q;
    // The first page says it is the last one: whatever is kept after it is not its continuation.
    const head = { ...(q.data as ListPage), nextCursor: null };
    return { ...q, data: head };
  });
  store.put({ ...good, queries: broken });
  const next = tab(store.shelf);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  expect(next.client.getQueryData<InfiniteData<ListPage>>(list.queryKey)?.pages).toHaveLength(1);
});

test("what is kept stays within its size: the latest videos that fit", async () => {
  const { store, first, videoId } = await visited();
  const { client } = first;
  const video = client.getQueryData<VideoDetail>(keys.video(videoId));
  if (!video) throw new Error("nothing was fetched");
  const long = { ...video, notesDraft: "字".repeat(40_000), notesThinking: "想".repeat(20_000) };
  const t = Date.now() + 1_000;
  for (let i = 0; i < 12; i++) another(client, long, `big${i}`, t + i);
  await first.keeper.flush();

  const snapshot = store.lying();
  const kept = snapshot?.queries.flatMap((q) => (q.kind === "video" ? q.id : [])) ?? [];
  // Twelve of these would be some 720 000 characters: the latest nine fit.
  expect(kept).toEqual(["big11", "big10", "big9", "big8", "big7", "big6", "big5", "big4", "big3"]);
  expect(JSON.stringify(snapshot).length).toBeLessThan(620_000);
  // The lists and who is signed in are not what gives way.
  expect(snapshot?.queries.filter((q) => q.kind === "me" || q.kind === "list")).toHaveLength(2);
});

test("a shelf that cannot be read, or holds something else, opens nothing", async () => {
  const { store, owner } = await visited();
  const good = store.lying();
  if (!good) throw new Error("nothing was written");
  expect((await loadKept(store.shelf))?.owner).toBe(owner);

  const me = good.queries.find((q) => q.kind === "me");
  const refused: [string, unknown][] = [
    ["nothing there", undefined],
    ["not a snapshot", "snapshot"],
    ["not a snapshot", 7],
    ["another layout", { ...good, v: good.v + 1 }],
    ["no owner", { ...good, owner: undefined }],
    ["no list of queries", { ...good, queries: "me" }],
    ["no time", { ...good, confirmedAt: "yesterday" }],
    ["nobody named as signed in", { ...good, queries: good.queries.filter((q) => q !== me) }],
    // The person it names is not the person it belongs to.
    ["someone else's", { ...good, owner: "u_someone_else" }],
    ["a damaged me", { ...good, queries: [{ ...me, data: { id: owner } }] }],
  ];
  for (const [why, lying] of refused) {
    store.put(lying);
    expect([why, await loadKept(store.shelf)]).toEqual([why, null]);
  }
  const broken: Shelf = { read: () => Promise.reject(new Error("closed")), update: async () => {} };
  expect(await loadKept(broken)).toBeNull();
  expect(await loadKept(null)).toBeNull();
});

test("a snapshot from longer ago than a session lasts opens nothing", async () => {
  const { store, owner } = await visited();
  const at = store.lying()?.confirmedAt ?? 0;
  expect((await loadKept(store.shelf, at + 6 * DAY))?.owner).toBe(owner);
  expect(await loadKept(store.shelf, at + 8 * DAY)).toBeNull();
});

test("an entry that no longer fits the contract is left out; the rest opens", async () => {
  const { store, videoId } = await visited();
  const good = store.lying();
  if (!good) throw new Error("nothing was written");
  const damaged = good.queries.map((q) => {
    // A video from before a field was added, a list in an order that no longer exists.
    if (q.kind === "video") return { ...q, data: { ...(q.data as object), media: undefined } };
    if (q.kind === "list") return { ...q, sort: "shortest" };
    if (q.kind === "limits") return { ...q, at: "noon" };
    return q;
  });
  store.put({ ...good, queries: [...damaged, { kind: "providers", at: 1, data: [] }, null] });
  const next = tab(store.shelf);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  expect(next.client.getQueryData(keys.me)).toBeDefined();
  expect(next.client.getQueryData(keys.categories)).toBeDefined();
  expect(next.client.getQueryData(keys.notes(videoId))).toBeDefined();
  expect(next.client.getQueryData(keys.video(videoId))).toBeUndefined();
  expect(next.client.getQueryData(keys.limits)).toBeUndefined();
  expect(next.client.getQueryData(list.queryKey)).toBeUndefined();
  expect(next.client.getQueryCache().getAll()).toHaveLength(3);

  // A video kept under one id that is another video is not that video.
  const swapped = good.queries.map((q) => (q.kind === "video" ? { ...q, id: "v_other" } : q));
  store.put({ ...good, queries: swapped });
  const restorable = await loadKept(store.shelf);
  expect(restorable?.queries.some((q) => q.key[0] === "video")).toBe(false);
});

test("nothing is written before the server has said who is signed in", async () => {
  const { store } = await visited();
  const before = JSON.stringify(store.lying());
  const next = tab(store.shelf);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  // Shown from last time and changed in the page, but not confirmed by anyone.
  next.client.setQueryData(keys.limits, { changed: true });
  next.client.removeQueries({ queryKey: keys.categories });
  await settled();
  await next.keeper.flush();
  expect(JSON.stringify(store.lying())).toBe(before);

  // Once the server has, the page's changes are written.
  await next.client.fetchQuery(meQuery);
  await settled();
  await next.keeper.flush();
  expect(store.lying()?.queries.some((q) => q.kind === "categories")).toBe(false);
});

test("signing out takes everything out of the browser, and the open tab cannot put it back", async () => {
  const { store, first } = await visited();
  expect(store.lying()?.queries.length).toBeGreaterThan(4);
  // What `forgetKept` does on the click.
  await store.shelf.update(() => null);
  expect(store.lying()).toBeUndefined();

  // The tab still holds the person's data and goes on changing it while the server answers.
  change(first.client);
  await settled();
  await first.keeper.flush();
  expect(store.lying()).toBeUndefined();
  expect(await loadKept(store.shelf)).toBeNull();

  // The server has answered: the page is emptied for the login page. Still nothing lies there.
  change(first.client);
  forgetWhoIsSignedIn(first.client);
  await settled();
  await first.keeper.flush();
  expect(store.lying()).toBeUndefined();
});

test("when signing out did not go through, what the page shows is kept again", async () => {
  const { store, first, owner } = await visited();
  await store.shelf.update(() => null);
  // The server says once more who is signed in (the sign-out path asks it).
  await first.client.invalidateQueries({ queryKey: keys.me });
  await first.client.fetchQuery(meQuery);
  await settled();
  await first.keeper.flush();
  expect(store.lying()?.owner).toBe(owner);
  expect(store.lying()?.queries.length).toBeGreaterThan(4);
});

test("a session the server no longer knows leaves nothing of the person in the browser", async () => {
  const { world, store, first } = await visited();
  world.endSession();
  const refused = await first.client
    .fetchQuery({ ...limitsQuery, staleTime: 0 })
    .catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: "unauthorized" });
  // What main.tsx does with that error.
  await first.keeper.forget();
  expect(store.lying()).toBeUndefined();

  change(first.client);
  await settled();
  await first.keeper.flush();
  expect(store.lying()).toBeUndefined();
});

test("a page that opened on nothing and is refused clears what still lay in the browser", async () => {
  const { world, store } = await visited();
  // Too old to open on, say: the page starts empty, and the server knows no session.
  world.endSession();
  const next = tab(store.shelf);
  await next.client.fetchQuery(meQuery).catch(() => undefined);
  await next.keeper.forget();
  expect(store.lying()).toBeUndefined();
});

test("each time the server confirms who is signed in, what is kept is good for another week", async () => {
  const world = server();
  const owner = await world.signIn("admin");
  const store = memoryShelf();
  let clock = Date.parse("2026-10-01T08:00:00Z");
  const first = tab(store.shelf, () => clock);
  await visit(first.client);
  await first.keeper.flush();
  expect(store.lying()?.confirmedAt).toBe(clock);
  expect(await loadKept(store.shelf, clock + 8 * DAY)).toBeNull();

  // Five days on they come back; nothing has changed on the server.
  clock += 5 * DAY;
  await first.client.fetchQuery({ ...meQuery, staleTime: 0 });
  await settled();
  expect((await loadKept(store.shelf, clock + 6 * DAY))?.owner).toBe(owner);
  expect(store.lying()?.queries.length).toBeGreaterThan(4);
});

test("a video taken out of the page (deleted) is no longer kept", async () => {
  const { store, first, videoId } = await visited();
  const ids = () => store.lying()?.queries.flatMap((q) => ("id" in q ? `${q.kind} ${q.id}` : []));
  expect(ids()).toEqual([`video ${videoId}`, `notes ${videoId}`]);
  first.client.removeQueries({ queryKey: keys.video(videoId) });
  await settled();
  await first.keeper.flush();
  expect(ids()).toEqual([]);
});

test("answers that change nothing are not written again", async () => {
  const { store, first, videoId } = await visited();
  const before = store.writes();
  // A video polled while it is worked on, answering the same each time.
  const { client } = first;
  for (let i = 0; i < 3; i++) {
    await client.fetchQuery({ ...videoQuery(videoId), staleTime: 0 });
    await settled();
    await first.keeper.flush();
  }
  expect(store.writes()).toBe(before);
  // One that does change is.
  change(client);
  await settled();
  await first.keeper.flush();
  expect(store.writes()).toBe(before + 1);
});

test("a card that changes on a later page of the list is written too", async () => {
  const { store, first } = await visited();
  const { client } = first;
  const before = store.writes();
  // A card on the second page finishes; the first page is untouched.
  client.setQueryData<InfiniteData<ListPage>>(list.queryKey, (old) =>
    old
      ? {
          ...old,
          pages: old.pages.map((page, i) =>
            i === 1
              ? { ...page, items: page.items.map((v) => ({ ...v, title: "改过的标题" })) }
              : page,
          ),
        }
      : old,
  );
  await settled();
  await first.keeper.flush();
  expect(store.writes()).toBe(before + 1);
  const kept = store.lying()?.queries.find((q) => q.kind === "list");
  expect(JSON.stringify(kept?.kind === "list" ? kept.more : null)).toContain("改过的标题");
});

test("someone else signing in finds nothing of the person before", async () => {
  const { world, store, first, owner, videoId } = await visited("admin");
  expect(JSON.stringify(store.lying())).toContain(videoId);
  // The login page: sign in, empty the page, ask who this is.
  const member = await world.signIn("member");
  expect(member).not.toBe(owner);
  first.client.clear();
  await first.client.fetchQuery(meQuery);
  await settled();
  // From the moment the server has named them, before anything of theirs is written.
  expect(store.lying()).toMatchObject({ owner: member, queries: [] });
  await first.keeper.flush();

  expect(store.lying()?.owner).toBe(member);
  expect(JSON.stringify(store.lying())).not.toContain(videoId);
  expect(store.lying()?.queries.map((q) => q.kind)).toEqual(["me"]);
  // Nothing was dropped behind the login page's back: it had emptied the page itself.
  expect(first.others).toEqual([]);
});

test("a page opened on one person's data drops all of it when the server names another", async () => {
  const { world, store, owner, videoId } = await visited("admin");
  const member = await world.signIn("member");
  const next = tab(store.shelf);
  const kept = await loadKept(store.shelf);
  if (kept) next.keeper.restore(kept);
  expect(next.client.getQueryData(keys.video(videoId))).toBeDefined();

  const me = await next.client.fetchQuery(meQuery);
  expect(me.id).toBe(member);
  await settled();
  expect(next.others).toEqual(["other"]);
  for (const key of [keys.limits, keys.categories, list.queryKey, keys.video(videoId)]) {
    expect([key, next.client.getQueryData(key)]).toEqual([key, undefined]);
  }
  expect(next.client.getQueryData(meQuery.queryKey)?.id).toBe(member);
  await next.keeper.flush();
  expect(store.lying()?.owner).toBe(member);
  expect(JSON.stringify(store.lying())).not.toContain(videoId);
  expect(JSON.stringify(store.lying())).not.toContain(owner);
});

test("a tab left open as one person cannot write into, or wipe, the next person's snapshot", async () => {
  const { world, store, first } = await visited("admin");
  // Another tab: the member signs in there and the shelf becomes theirs.
  const member = await world.signIn("member");
  const second = tab(store.shelf);
  await second.client.fetchQuery(meQuery);
  await second.client.fetchQuery(limitsQuery);
  await settled();
  await second.keeper.flush();
  const theirs = JSON.stringify(store.lying());
  expect(store.lying()?.owner).toBe(member);

  // The first tab still holds the admin's data, and something in it changes.
  change(first.client);
  await settled();
  await first.keeper.flush();
  expect(JSON.stringify(store.lying())).toBe(theirs);
  // Its own session ending is no reason to remove what is the member's.
  await first.keeper.forget();
  expect(JSON.stringify(store.lying())).toBe(theirs);
});

test("a video the server says is gone is not kept; one it could not be asked about is", async () => {
  const { world, store, first, videoId } = await visited();
  const { client } = first;
  const kept = () => store.lying()?.queries.some((q) => q.kind === "video" && q.id === videoId);
  expect(kept()).toBe(true);

  // The connection drops: the last known video stays.
  world.unplug();
  await client.invalidateQueries({ queryKey: keys.video(videoId), refetchType: "none" });
  await client.fetchQuery(videoQuery(videoId)).catch(() => undefined);
  expect(client.getQueryState(keys.video(videoId))?.status).toBe("error");
  change(client);
  await settled();
  await first.keeper.flush();
  expect(kept()).toBe(true);

  // The server answers that there is no such video.
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: "not_found", message: "视频不存在" } }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
  await client.fetchQuery(videoQuery(videoId)).catch(() => undefined);
  expect(client.getQueryData(keys.video(videoId))).toBeDefined();
  await settled();
  await first.keeper.flush();
  expect(kept()).toBe(false);
});

test("what is kept is held in the page for the whole visit, so a later write still has it", async () => {
  const { client } = tab(memoryShelf().shelf);
  // A video put back from the shelf and not opened during this visit has nothing reading it: by
  // default the page drops such a query after five minutes, and the next write would lose it.
  // (Asked of the client's settings: under `bun test` nothing is ever dropped.)
  const forever = Number.POSITIVE_INFINITY;
  const held = [keys.me, keys.limits, keys.categories, list.queryKey, keys.video("v"), keys.notes("v")]; // biome-ignore format: one row reads better
  for (const key of held) {
    expect([key, client.getQueryDefaults(key).gcTime]).toEqual([key, forever]);
  }
  // What is not kept is dropped as before: a transcript is megabytes.
  expect(client.getQueryDefaults(keys.transcript("v")).gcTime).toBeUndefined();
  expect(client.getQueryDefaults(keys.search("q")).gcTime).toBeUndefined();
});

test("after signing out the login page opens without asking the server who is signed in", async () => {
  const { world, first } = await visited();
  const { client } = first;
  world.asked.length = 0;
  forgetWhoIsSignedIn(client);
  expect(await whoIsSignedIn(client)).toBeNull();
  expect(world.asked).toEqual([]);
  expect(client.getQueryData(keys.me)).toBeUndefined();
  expect(client.getQueryData<InfiniteData<ListPage>>(list.queryKey)).toBeUndefined();
});
