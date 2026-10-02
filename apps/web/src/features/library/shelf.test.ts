import { expect, test } from "bun:test";
import type { LibraryCategories, VideoSummary } from "@verbatim/contract";
import {
  categoryChips,
  groupByAdded,
  parseLibrarySearch,
  shownTags,
  withoutDeleted,
} from "./shelf";

/** Local time, as the page groups by the viewer's own calendar. */
const at = (day: number, hour = 12, minute = 0) => new Date(2026, 9, day, hour, minute);
const added = (date: Date) => ({ createdAt: date.toISOString() });
const labels = (groups: { label: string; items: unknown[] }[]) =>
  groups.map((g) => `${g.label} ${g.items.length}`);

test("今天 starts at local midnight and 本周 at Monday's", () => {
  // Sunday 4 October 2026; that week began on Monday 28 September.
  const now = at(4, 10);
  const items = [
    added(at(4, 0, 0)), // today, first minute
    added(at(3, 23, 59)), // Saturday
    added(new Date(2026, 8, 28, 0, 0)), // Monday, first minute
    added(new Date(2026, 8, 27, 23, 59)), // the Sunday before
  ];
  expect(labels(groupByAdded(items, "newest", now))).toEqual(["今天 1", "本周 2", "更早 1"]);
  // On a Monday, 本周 is only today: yesterday is already 更早.
  expect(labels(groupByAdded([added(at(5, 9)), added(at(4, 22))], "newest", at(5, 10)))).toEqual([
    "今天 1",
    "更早 1",
  ]);
});

test("oldest first turns the groups around; by length there is one group; empty ones are left out", () => {
  const now = at(4, 10);
  const items = [added(new Date(2026, 8, 1)), added(at(4, 9))];
  expect(labels(groupByAdded(items, "oldest", now))).toEqual(["更早 1", "今天 1"]);
  expect(labels(groupByAdded(items, "longest", now))).toEqual(["按时长 2"]);
  expect(groupByAdded([], "longest", now)).toEqual([]);
});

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
