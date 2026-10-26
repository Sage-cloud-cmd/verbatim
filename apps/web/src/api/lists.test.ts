import { expect, test } from "bun:test";
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import type {
  LibraryCategories,
  LibraryCategory,
  LibraryItem,
  LibrarySort,
  VideoSummary,
} from "@verbatim/contract";
import { itemKey, videoItem, videosOf } from "./items";
import { addVideo, withAdded, withVideo } from "./lists";
import { summaryOf } from "./progress";
import { keys, type ListPage } from "./queries";

const at = (minutesAgo: number) => new Date(Date.UTC(2026, 8, 1, 12, -minutesAgo)).toISOString();
const video = (id: string, minutesAgo: number, more: Partial<VideoSummary> = {}): VideoSummary => ({
  id,
  title: id,
  platform: "web",
  sourceUrl: `https://media.example.com/${id}.mp3`,
  durationMs: 60_000,
  createdAt: at(minutesAgo),
  transcript: { state: "ready" },
  notes: { state: "none" },
  coverUrl: null,
  ...more,
});
const page = (
  sort: LibrarySort,
  ids: VideoSummary[],
  nextCursor: string | null,
  total: number,
): ListPage => ({ items: ids.map(videoItem), nextCursor, total, sort });
const ids = (pages: readonly ListPage[]) =>
  pages.map((p) => p.items.map((item) => itemKey(item).replace(/^video:/, "")).join(","));

const submitted = video("new", 0, {
  durationMs: null,
  transcript: { state: "queued", position: 1 },
  notes: { state: "waiting" },
});

test("a new video is the first card of the newest-first list", () => {
  const pages = [
    page("newest", [video("a", 5), video("b", 9)], "cursor", 5),
    page("newest", [video("c", 20)], null, 5),
  ];
  const next = withVideo(pages, submitted, "newest");
  expect(ids(next)).toEqual(["new,a,b", "c"]);
  expect(next.map((p) => p.total)).toEqual([6, 6]);
});

test("in an order where it comes last, it shows only once the list is loaded to its end", () => {
  const partly = [page("oldest", [video("c", 20), video("b", 9)], "cursor", 3)];
  // More pages to come: it belongs on one of those. The category still has one more video.
  expect(ids(withVideo(partly, submitted, "oldest"))).toEqual(["c,b"]);
  expect(withVideo(partly, submitted, "oldest")[0]?.total).toBe(4);
  const whole = [
    page("oldest", [video("c", 20)], "cursor", 2),
    page("oldest", [video("b", 9)], null, 2),
  ];
  expect(ids(withVideo(whole, submitted, "oldest"))).toEqual(["c", "b,new"]);
});

test("by length, a video whose length is not known yet goes after the ones that have one", () => {
  const pages = [
    page("longest", [video("long", 9, { durationMs: 900_000 }), video("short", 5)], null, 2),
  ];
  expect(ids(withVideo(pages, submitted, "longest"))).toEqual(["long,short,new"]);
  const known = { ...submitted, durationMs: 300_000 };
  expect(ids(withVideo(pages, known, "longest"))).toEqual(["long,new,short"]);
});

test("a video already listed is replaced where it stands, not listed twice", () => {
  const pages = [page("newest", [video("a", 5), video("b", 9)], null, 2)];
  const again = video("b", 9, { title: "renamed" });
  const next = withVideo(pages, again, "newest");
  expect(ids(next)).toEqual(["a,b"]);
  expect(videosOf(next[0]?.items ?? [])[1]?.title).toBe("renamed");
  expect(next[0]?.total).toBe(2);
});

const counts: LibraryCategories = {
  total: 3,
  active: 0,
  failed: 1,
  untagged: 1,
  tags: [{ tag: "#学习方法", count: 2 }],
};

test("the counts gain the new video in every category it falls in", () => {
  expect(withAdded(counts, submitted)).toEqual({ ...counts, total: 4, active: 1, untagged: 2 });
  const tagged = video("t", 0, { title: "番茄钟 #学习方法 #效率" });
  expect(withAdded(counts, tagged)).toEqual({
    ...counts,
    total: 4,
    tags: [
      { tag: "#学习方法", count: 3 },
      { tag: "#效率", count: 1 },
    ],
  });
});

function clientWith(lists: [LibraryCategory | undefined, LibrarySort, ListPage[]][]) {
  const client = new QueryClient();
  for (const [category, sort, pages] of lists) {
    client.setQueryData<InfiniteData<ListPage>>(keys.videoList(category, sort), {
      pages,
      pageParams: pages.map(() => undefined),
    });
  }
  client.setQueryData(keys.categories, counts);
  return client;
}
const listed = (client: QueryClient, category: LibraryCategory | undefined, sort: LibrarySort) =>
  ids(client.getQueryData<InfiniteData<ListPage>>(keys.videoList(category, sort))?.pages ?? []);

test("a submitted link shows in the lists it belongs in the moment the server has answered", () => {
  const client = clientWith([
    [undefined, "newest", [page("newest", [video("a", 5)], null, 1)]],
    ["active", "newest", [page("newest", [], null, 0)]],
    ["failed", "newest", [page("newest", [video("f", 30)], null, 1)]],
    ["#学习方法", "newest", [page("newest", [video("m", 40)], null, 1)]],
    ["untagged", "oldest", [page("oldest", [video("a", 5)], null, 1)]],
  ]);
  addVideo(client, submitted);
  // No request has answered (there is no server here): what follows is from the patch alone.
  expect(listed(client, undefined, "newest")).toEqual(["new,a"]);
  expect(listed(client, "active", "newest")).toEqual(["new"]);
  expect(listed(client, "untagged", "oldest")).toEqual(["a,new"]);
  // Not failed, not tagged: those lists are left as they were.
  expect(listed(client, "failed", "newest")).toEqual(["f"]);
  expect(listed(client, "#学习方法", "newest")).toEqual(["m"]);
  expect(client.getQueryData<LibraryCategories>(keys.categories)).toMatchObject({
    total: 4,
    active: 1,
  });
  // And the lists are marked to be fetched again, for the server's own word.
  expect(client.getQueryState(keys.videoList(undefined, "newest"))?.isInvalidated).toBe(true);
});

test("a list holds a summary, not the whole record it was read from", () => {
  const detail = {
    ...submitted,
    transcriptRevision: 2,
    language: "zh",
    transcriptInfo: null,
    media: { available: false, expiresAt: null },
    transcribeAgain: true,
    notesDraft: "…",
    notesThinking: null,
  };
  expect(summaryOf(detail)).toEqual({ ...submitted, transcriptRevision: 2 });
});

// ---------------------------------------------------------------- series

const part = (id: string, index: number, more: Partial<VideoSummary> = {}): VideoSummary =>
  video(id, 0, {
    durationMs: null,
    transcript: { state: "queued", position: 1 },
    notes: { state: "waiting" },
    series: { id: "s", title: "整套课", index, total: 9 },
    ...more,
  });
const seriesCard = (inLibrary: number, minutesAgo: number): LibraryItem => ({
  kind: "series",
  series: {
    id: "s",
    title: "整套课",
    platform: "bilibili",
    sourceUrl: null,
    partsTotal: 9,
    parts: { inLibrary, ready: inLibrary, active: 0, failed: 0 },
    durationMs: 600_000,
    coverUrl: null,
    createdAt: at(minutesAgo + 30),
    updatedAt: at(minutesAgo),
  },
});
const itemsOf = (client: QueryClient, category: LibraryCategory | undefined) =>
  client.getQueryData<InfiniteData<ListPage>>(keys.videoList(category, "newest"))?.pages ?? [];

test("a new part of a series already listed goes into its card, and is a card of its own under 处理中", () => {
  const client = clientWith([[undefined, "newest", [page("newest", [video("a", 5)], null, 2)]]]);
  client.setQueryData<InfiniteData<ListPage>>(keys.videoList(undefined, "newest"), (old) =>
    old
      ? {
          ...old,
          pages: [
            {
              ...page("newest", [], null, 2),
              items: [videoItem(video("a", 5)), seriesCard(2, 20)],
            },
          ],
        }
      : old,
  );
  client.setQueryData<InfiniteData<ListPage>>(keys.videoList("active", "newest"), {
    pages: [page("newest", [], null, 0)],
    pageParams: [undefined],
  });
  addVideo(client, part("p3", 3));

  const [all] = itemsOf(client, undefined);
  // Still two items: the series' card counts one more part, under way.
  expect(all?.items.map(itemKey)).toEqual(["video:a", "series:s"]);
  expect(all?.total).toBe(2);
  const card = all?.items[1];
  expect(card?.kind === "series" ? card.series.parts : null).toEqual({
    inLibrary: 3,
    ready: 2,
    active: 1,
    failed: 0,
  });
  // 处理中 lists the very video to look at.
  expect(itemsOf(client, "active")[0]?.items.map(itemKey)).toEqual(["video:p3"]);
});

test("a part of a series not listed yet comes in as that series' card, where the order has it", () => {
  const client = clientWith([[undefined, "newest", [page("newest", [video("a", 5)], null, 1)]]]);
  addVideo(client, part("p1", 1));
  const [all] = itemsOf(client, undefined);
  expect(all?.items.map(itemKey)).toEqual(["series:s", "video:a"]);
  expect(all?.total).toBe(2);
});
