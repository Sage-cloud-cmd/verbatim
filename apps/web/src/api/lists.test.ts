import { expect, test } from "bun:test";
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import type {
  LibraryCategories,
  LibraryCategory,
  LibrarySort,
  VideoSummary,
} from "@verbatim/contract";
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
): ListPage => ({ items: ids, nextCursor, total, sort });
const ids = (pages: readonly ListPage[]) => pages.map((p) => p.items.map((v) => v.id).join(","));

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
  expect(next[0]?.items[1]?.title).toBe("renamed");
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
