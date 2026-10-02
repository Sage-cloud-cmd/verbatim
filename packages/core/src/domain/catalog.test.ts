import { expect, test } from "bun:test";
import type { LibrarySort, VideoSummary } from "@verbatim/contract";
import { compareOrder, countCategories, inCategory, orderKey } from "./catalog";

type Video = Pick<
  VideoSummary,
  "id" | "title" | "durationMs" | "createdAt" | "transcript" | "notes"
>;

const ready: Pick<VideoSummary, "transcript" | "notes"> = {
  transcript: { state: "ready" },
  notes: { state: "ready", edited: false, stale: false },
};

function video(id: string, title: string, extra: Partial<Video> = {}): Video {
  return {
    id,
    title,
    durationMs: 60_000,
    createdAt: "2026-10-01T00:00:00.000Z",
    ...ready,
    ...extra,
  };
}

const library: Video[] = [
  video("a", "贝叶斯 #考研数学 #概率论"),
  video("b", "极限 #考研数学", { transcript: { state: "transcribing", progress: 40 } }),
  video("c", "组会录音", {
    notes: { state: "failed", error: { code: "llm_failed", detail: null } },
  }),
  video("d", "学习C#编程", { notes: { state: "generating", progress: 10 } }),
  video("e", "再讲极限 #考研数学 #考研数学"),
  video("f", "补录", { notes: { state: "queued" } }),
];

test("categories: processing, failed, untagged and each hashtag, counted over the whole library", () => {
  expect(countCategories(library)).toEqual({
    total: 6,
    active: 3,
    failed: 1,
    untagged: 3,
    tags: [
      { tag: "#考研数学", count: 3 },
      { tag: "#概率论", count: 1 },
    ],
  });
  const ids = (category: Parameters<typeof inCategory>[1]) =>
    library.filter((v) => inCategory(v, category)).map((v) => v.id);
  expect(ids(undefined)).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(ids("active")).toEqual(["b", "d", "f"]);
  expect(ids("failed")).toEqual(["c"]);
  expect(ids("untagged")).toEqual(["c", "d", "f"]);
  expect(ids("#考研数学")).toEqual(["a", "b", "e"]);
  expect(ids("#编程")).toEqual([]);
});

test("orders: newest, oldest, longest (unknown lengths last), ties broken by id", () => {
  const at = (day: number) => `2026-10-0${day}T00:00:00.000Z`;
  const videos = [
    video("p", "", { createdAt: at(1), durationMs: 600_000 }),
    video("q", "", { createdAt: at(3), durationMs: null }),
    video("r", "", { createdAt: at(2), durationMs: 600_000 }),
    video("s", "", { createdAt: at(2), durationMs: 30_000 }),
  ];
  const sorted = (sort: LibrarySort) =>
    [...videos]
      .sort((a, b) => compareOrder(orderKey(a, sort), orderKey(b, sort), sort))
      .map((v) => v.id);
  expect(sorted("newest")).toEqual(["q", "s", "r", "p"]);
  expect(sorted("oldest")).toEqual(["p", "r", "s", "q"]);
  expect(sorted("longest")).toEqual(["r", "p", "s", "q"]);
});
