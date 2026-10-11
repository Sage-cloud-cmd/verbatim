import { expect, test } from "bun:test";
import type { LibraryCategories, VideoSummary } from "@verbatim/contract";
import { categoryChips, parseLibrarySearch, shownTags, withoutDeleted } from "./shelf";

const counts: LibraryCategories = {
  total: 6,
  active: 0,
  failed: 1,
  untagged: 2,
  tags: [
    { tag: "#考研数学", count: 3 },
    { tag: "#学习方法", count: 1 },
  ],
};
const chipLabels = (c: LibraryCategories, selected?: Parameters<typeof categoryChips>[1]) =>
  categoryChips(c, selected).map((chip) => `${chip.label} ${chip.count}`);

test("chips: 处理中 and 失败 only when they hold videos, 未分类 only beside hashtags", () => {
  expect(chipLabels(counts)).toEqual([
    "全部 6",
    "失败 1",
    "#考研数学 3",
    "#学习方法 1",
    "未分类 2",
  ]);
  expect(chipLabels({ ...counts, tags: [], untagged: 6 })).toEqual(["全部 6", "失败 1"]);
  expect(chipLabels({ ...counts, untagged: 0, active: 2 })).toEqual([
    "全部 6",
    "处理中 2",
    "失败 1",
    "#考研数学 3",
    "#学习方法 1",
  ]);
});

test("the selected category keeps its chip after its last video is gone", () => {
  const none = { ...counts, failed: 0, untagged: 0, tags: [] };
  expect(chipLabels(none, "failed")).toEqual(["全部 6", "失败 0"]);
  expect(chipLabels(none, "#读书会")).toEqual(["全部 6", "#读书会 0"]);
  expect(chipLabels(none, "untagged")).toEqual(["全部 6", "未分类 0"]);
});

type Listed = Pick<VideoSummary, "title" | "transcript" | "notes">;
const video = (title: string, transcript: Listed["transcript"] = { state: "ready" }): Listed => ({
  title,
  transcript,
  notes: { state: "none" },
});

test("deleted videos come out of every count they were in, once each", () => {
  const after = withoutDeleted({ ...counts, active: 1 }, [
    video("高数 #考研数学 #考研数学", { state: "transcribing", progress: 40 }),
    video("组会录音", { state: "failed", error: { code: "asr_failed", detail: null } }),
  ]);
  expect(after).toEqual({
    total: 4,
    active: 0,
    failed: 0,
    untagged: 1,
    tags: [
      { tag: "#考研数学", count: 2 },
      { tag: "#学习方法", count: 1 },
    ],
  });
  // A hashtag whose only video was deleted drops out of the bar.
  expect(withoutDeleted(counts, [video("方法 #学习方法")]).tags).toEqual([
    { tag: "#考研数学", count: 3 },
  ]);
});

test("at most three hashtags show, and the one being listed is always among them", () => {
  const tags = ["#a", "#b", "#c", "#d", "#e"];
  expect(shownTags(tags, undefined)).toEqual({ shown: ["#a", "#b", "#c"], rest: ["#d", "#e"] });
  expect(shownTags(tags, "#e")).toEqual({ shown: ["#a", "#b", "#e"], rest: ["#c", "#d"] });
});

test("the URL keeps only categories and orders the server accepts; defaults stay out", () => {
  expect(parseLibrarySearch({ category: "#家庭教育", sort: "oldest" })).toEqual({
    category: "#家庭教育",
    sort: "oldest",
  });
  expect(parseLibrarySearch({ category: "家庭教育", sort: "newest" })).toEqual({});
  expect(parseLibrarySearch({ category: "#两个 词", sort: "fastest" })).toEqual({});
});

test("the search term lives in the URL beside the category, trimmed and never empty", () => {
  expect(parseLibrarySearch({ q: "  特征值 ", category: "failed" })).toEqual({
    q: "特征值",
    category: "failed",
  });
  expect(parseLibrarySearch({ q: "   " })).toEqual({});
  expect(parseLibrarySearch({ q: ["特征"] })).toEqual({});
  // Typed into the address as digits, the router hands over a number.
  expect(parseLibrarySearch({ q: 2026 })).toEqual({ q: "2026" });
  // No longer than the search route accepts.
  expect(parseLibrarySearch({ q: "长".repeat(300) }).q?.length).toBe(200);
});
