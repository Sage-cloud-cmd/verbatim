import { expect, test } from "bun:test";
import type { SearchHit } from "@verbatim/contract";
import { groupHits, nextPageBrings, videoCount } from "./searchGroups";

const hit = (videoId: string, startMs: number | null): SearchHit => ({
  videoId,
  title: `视频 ${videoId}`,
  platform: "bilibili",
  sourceUrl: null,
  coverUrl: null,
  match: startMs === null ? "title" : "transcript",
  startMs,
  snippet: "资产配置",
});

test("hits are grouped by video in the order the server first named each", () => {
  const groups = groupHits([hit("b", 9_000), hit("a", null), hit("b", 2_000), hit("a", 7_000)]);
  expect(groups.map((g) => g.videoId)).toEqual(["b", "a"]);
  expect(groups.map((g) => g.lines.map((l) => l.startMs))).toEqual([[2_000, 9_000], [7_000]]);
  expect(groups.map((g) => g.titleMatch)).toEqual([false, true]);
  // As loaded: a title match counts as one.
  expect(groups.map((g) => g.count)).toEqual([2, 2]);
});

test("a row first shows the three lines the server named first, in spoken order", () => {
  // The server names a video's best matches first; a later page adds more of them.
  const seconds = [50, 10, 30, 5, 70, 40];
  const [group] = groupHits(seconds.map((s) => hit("a", s * 1_000)));
  expect(group?.firstLines.map((l) => l.startMs / 1_000)).toEqual([10, 30, 50]);
  // Opened, all of them, in spoken order.
  expect(group?.lines.map((l) => l.startMs / 1_000)).toEqual([5, 10, 30, 40, 50, 70]);
  // Three or fewer: nothing is held back.
  const [few] = groupHits([hit("b", 9_000), hit("b", 2_000)]);
  expect(few?.firstLines).toEqual(few?.lines ?? []);
});

test("the server's count per video wins over what is loaded, never below it", () => {
  const videos = [
    { videoId: "a", title: "视频 a", hits: 12 },
    { videoId: "b", title: "视频 b", hits: 1 },
  ];
  const groups = groupHits([hit("a", 1_000), hit("b", 1_000), hit("b", 5_000)], videos);
  // The library changed between pages: more loaded than the count said.
  expect(groups.map((g) => g.count)).toEqual([12, 2]);
});

test("the number of videos is the server's, and says when there may be more", () => {
  const groups = groupHits([hit("a", 1_000)]);
  expect(videoCount(groups, undefined)).toEqual({ count: 1, atLeast: false });
  const fifty = Array.from({ length: 50 }, (_, i) => ({ videoId: `v${i}`, title: "", hits: 1 }));
  expect(videoCount(groups, fifty)).toEqual({ count: 50, atLeast: true });
  expect(videoCount(groups, fifty.slice(0, 3))).toEqual({ count: 3, atLeast: false });
});

test("with fifty videos listed there may be more: the next page is judged by what the last brought", () => {
  const listed = Array.from({ length: 50 }, (_, i) => ({ videoId: `v${i}`, title: "", hits: 2 }));
  const first = { hits: listed.map((v) => hit(v.videoId, 1_000)) };
  const second = { hits: listed.map((v) => hit(v.videoId, 2_000)) };
  const groups = groupHits([...first.hits, ...second.hits]);
  // Every listed video has its row, and still: the server lists no more than fifty.
  expect(nextPageBrings([first], groupHits(first.hits), listed)).toEqual({
    rows: true,
    videos: true,
  });
  expect(nextPageBrings([first, second], groups, listed)).toEqual({ rows: false, videos: true });
  // Fewer listed and all shown: nothing but more of their lines is left.
  const few = listed.slice(0, 49);
  expect(nextPageBrings([first], groupHits(first.hits), few)).toEqual({
    rows: false,
    videos: false,
  });
});
