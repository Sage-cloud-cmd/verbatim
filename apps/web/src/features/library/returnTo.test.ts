import { expect, test } from "bun:test";
import { backFrom, backTarget, noteLocation } from "./returnTo";

test("the arrow goes back in history only when the library is the page just before", () => {
  const trail = new Map([
    [0, "/"],
    [1, "/videos/v1"],
    [2, "/settings"],
    [3, "/videos/v2"],
  ]);
  const last = { category: "failed", sort: "oldest" } as const;
  expect(backTarget(trail, 1, last)).toEqual({ kind: "history" });
  // The page before is not the library: going back in history would land somewhere else.
  expect(backTarget(trail, 3, last)).toEqual({ kind: "library", search: last });
  // Opened from its address or reloaded: nothing is known about what came before.
  expect(backTarget(new Map(), 5, last)).toEqual({ kind: "library", search: last });
  expect(backTarget(trail, 0, {})).toEqual({ kind: "library", search: {} });
});

test("a page opened directly returns to the library in the category and order last used", () => {
  noteLocation(0, "/", { category: "#家庭教育", sort: "longest", q: "特征" });
  noteLocation(1, "/videos/v1", { t: 1200 });
  // From the library itself: straight back, the address (search term and all) is still there.
  expect(backFrom(1)).toEqual({ kind: "history" });
  // The same video opened in a later history entry, with something else in between.
  noteLocation(2, "/settings", {});
  noteLocation(3, "/videos/v1", {});
  expect(backFrom(3)).toEqual({
    kind: "library",
    // The search term is not a place to return to; a video's own `t` never was the library's.
    search: { category: "#家庭教育", sort: "longest" },
  });
});

test("going forward again over an old history entry forgets what was there", () => {
  noteLocation(10, "/", {});
  noteLocation(11, "/videos/v1", {});
  expect(backFrom(11)).toEqual({ kind: "history" });
  // Back to 10, then on to settings (which takes place 11), then a video at 12.
  noteLocation(11, "/settings", {});
  noteLocation(12, "/videos/v1", {});
  expect(backFrom(12).kind).toBe("library");
});

test("a part of a series goes back to its series' page, in history when that is the page before", () => {
  const trail = new Map([
    [0, "/series/s1"],
    [1, "/videos/v1"],
    [2, "/videos/v2"],
    [3, "/"],
    [4, "/videos/v3"],
  ]);
  expect(backTarget(trail, 1, {}, "s1")).toEqual({ kind: "history" });
  // From the part before it (上一节 / 下一节): to the series' page, not back to that part.
  expect(backTarget(trail, 2, {}, "s1")).toEqual({ kind: "series", id: "s1" });
  // Another series' page before it is not this one's.
  expect(backTarget(trail, 1, {}, "s2")).toEqual({ kind: "series", id: "s2" });
  // From the library (a search, 处理中): still to its series, which is what the arrow says.
  expect(backTarget(trail, 4, { sort: "oldest" }, "s1")).toEqual({ kind: "series", id: "s1" });
  // Not part of a series: the library, as before.
  expect(backTarget(trail, 4, {}, null)).toEqual({ kind: "history" });
});
