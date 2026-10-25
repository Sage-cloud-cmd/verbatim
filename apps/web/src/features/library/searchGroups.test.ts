import { expect, test } from "bun:test";
import type { SearchHit } from "@verbatim/contract";
import { groupHits, videoCount } from "./searchGroups";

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
