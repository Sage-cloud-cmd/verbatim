import { expect, test } from "bun:test";
import type { SeriesOverview, VideoSummary } from "@verbatim/contract";
import {
  currentPart,
  formatLength,
  neighbours,
  overviewView,
  partFlag,
  partName,
  partWithoutNotes,
  placeText,
  seriesProgress,
  titleEdit,
} from "./view";

const counts = (inLibrary: number, ready: number, active: number, failed: number) => ({
  inLibrary,
  ready,
  active,
  failed,
});

test("a series' card shows a bar until every part is transcribed, and says how many failed", () => {
  expect(seriesProgress({ partsTotal: 9, parts: counts(9, 2, 6, 1) })).toEqual({
    text: "已转 2 / 9 节",
    failed: "1 节失败",
    bar: 2 / 9,
  });
  expect(seriesProgress({ partsTotal: 9, parts: counts(9, 9, 0, 0) })).toEqual({
    text: "9 节",
    failed: null,
    bar: null,
  });
  // Parts not in the library yet are not transcribed either.
  expect(seriesProgress({ partsTotal: 9, parts: counts(3, 3, 0, 0) }).text).toBe("已转 3 / 9 节");
  // A source that does not say how many it has: as many as are in the library.
  expect(seriesProgress({ partsTotal: null, parts: counts(4, 4, 0, 0) }).text).toBe("4 节");
});

test("lengths read as people say them", () => {
  expect(formatLength(83 * 60_000)).toBe("1 小时 23 分");
  expect(formatLength(120 * 60_000)).toBe("2 小时");
  expect(formatLength(45 * 60_000)).toBe("45 分钟");
  expect(formatLength(null)).toBe("");
});

test("a part is named without the series' tag at the end of its title", () => {
  expect(partName("第二节：装好 Codex #Codex做AI漫剧")).toBe("第二节：装好 Codex");
});

test("renaming a part edits its name alone and keeps the hashtags it had", () => {
  const ref = { id: "s1", title: "Codex做AI漫剧", index: 2, total: 9 };
  const edit = titleEdit({ title: "第二节：装好 Codex #Codex做AI漫剧 #AI", series: ref });
  expect(edit.initial).toBe("第二节：装好 Codex");
  expect(`装好 Codex${edit.suffix}`).toBe("装好 Codex #Codex做AI漫剧 #AI");
  // A video on its own is edited whole, hashtags and all.
  expect(titleEdit({ title: "北大学霸 #家庭教育", series: null })).toEqual({
    initial: "北大学霸 #家庭教育",
    suffix: "",
  });
});

const part = (transcript: VideoSummary["transcript"], notes: VideoSummary["notes"]) => ({
  transcript,
  notes,
});

test("the contents mark only the parts that are not done, the stuck ones as alerts", () => {
  const waiting = { state: "waiting" } as const;
  const ready = { state: "ready" } as const;
  const notes = { state: "ready", edited: false, stale: false } as const;
  const failed = { state: "failed", error: { code: "download_failed", detail: null } } as const;
  const notesFailed = { state: "failed", error: { code: "llm_failed", detail: null } } as const;
  expect(partFlag(part(ready, notes))).toBeNull();
  // Without a notes model, every part would be marked: the overview says it once instead.
  expect(partFlag(part(ready, { state: "unconfigured" }))).toBeNull();
  expect(partFlag(part({ state: "transcribing", progress: 30 }, waiting))?.tone).toBe("quiet");
  expect(partFlag(part({ state: "queued", position: 2 }, waiting))?.label).toBe("排队中");
  expect(partFlag(part(ready, { state: "generating", progress: 3 }))?.tone).toBe("quiet");
  expect(partFlag(part(failed, waiting))).toEqual({ tone: "alert", label: "转录失败" });
  expect(partFlag(part(ready, notesFailed))).toEqual({ tone: "alert", label: "笔记没写成" });
  expect(partFlag(part(ready, { state: "none" }))).toEqual({ tone: "alert", label: "没有笔记" });

  expect(partWithoutNotes(part({ state: "queued", position: 1 }, waiting))).toBe("还在转录");
  expect(partWithoutNotes(part(failed, waiting))).toBe("转录失败");
  expect(partWithoutNotes(part({ state: "ready" }, { state: "generating", progress: 3 }))).toBe(
    "正在写笔记",
  );
  expect(partWithoutNotes(part({ state: "ready" }, { state: "unconfigured" }))).toBe("还没有笔记");
});

const overview = (more: Partial<SeriesOverview>): SeriesOverview => ({
  state: "none",
  markdown: null,
  stale: false,
  updatedAt: null,
  model: null,
  error: null,
  ...more,
});

test("the overview block says as much as there is, and offers what can be done", () => {
  // No notes yet and nothing wrong: no block at all.
  expect(overviewView(overview({}), false)).toEqual({ kind: "hidden" });
  // No model: why, and the way to the settings.
  expect(overviewView(overview({ error: "还没配写笔记的模型" }), true)).toEqual({
    kind: "problem",
    text: "还没配写笔记的模型",
    settings: true,
    rewrite: false,
  });
  expect(overviewView(overview({ state: "waiting" }), false).kind).toBe("writing");
  expect(overviewView(overview({ state: "writing" }), false).kind).toBe("writing");
  expect(overviewView(overview({ state: "failed", error: "超时" }), false)).toEqual({
    kind: "problem",
    text: "概览没写成：超时",
    settings: false,
    rewrite: true,
  });
  expect(overviewView(overview({ state: "ready", markdown: "整套", stale: true }), false)).toEqual({
    kind: "ready",
    markdown: "整套",
    stale: true,
  });
});

test("the part being read is the last whose heading has reached the line", () => {
  const sections = [
    { index: 1, top: -900 },
    { index: 2, top: -40 },
    { index: 4, top: 300 },
  ];
  expect(currentPart(sections, 90, false)).toBe(2);
  // Before any heading has reached it: the first.
  expect(currentPart([{ index: 1, top: 400 }, ...sections.slice(2)], 90, false)).toBe(1);
  // Exactly on the line counts as reached (where a jump puts the heading).
  expect(currentPart(sections, 300, false)).toBe(4);
  // At the end of the page a short last part is the one, though it cannot come up to the line.
  expect(currentPart(sections, 90, true)).toBe(4);
  expect(currentPart([], 90, false)).toBeNull();
});

test("the parts before and after a video pass over those not in the library", () => {
  const parts = [3, 1, 5, 6].map((index) => ({
    index,
    video: { id: `v${index}`, title: `第 ${index} 节 #课` },
  }));
  expect(neighbours(parts, "v3")).toEqual({
    prev: { id: "v1", index: 1, name: "第 1 节" },
    next: { id: "v5", index: 5, name: "第 5 节" },
  });
  expect(neighbours(parts, "v1").prev).toBeNull();
  expect(neighbours(parts, "v6").next).toBeNull();
  expect(neighbours(parts, "gone")).toEqual({ prev: null, next: null });
});

test("a part's place counts as many parts as the series is known to have", () => {
  const ref = { id: "s", title: "课", index: 2, total: 9 };
  expect(placeText(ref, undefined)).toBe("第 2 / 9 节");
  expect(placeText({ ...ref, total: null }, undefined)).toBe("第 2 节");
});
