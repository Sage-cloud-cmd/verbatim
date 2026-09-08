/**
 * 钉住单栏左右滑切栏的判据（frontend/src/detail/swipe.ts）。
 *
 * 判错了不会报错，只会变成「我明明在竖着滚，它突然翻页了」。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PANE_ORDER,
  paneAfterSwipe,
  SWIPE_THRESHOLD,
  swipeIntent,
} from "../src/detail/swipe.ts";

test("位移不到阈值不算切页", () => {
  assert.equal(swipeIntent(-(SWIPE_THRESHOLD - 1), 0), null);
  assert.equal(swipeIntent(SWIPE_THRESHOLD - 1, 0), null);
  assert.equal(swipeIntent(-SWIPE_THRESHOLD, 0), "next");
});

test("竖向滚动时手指从来不是完全垂直的，横向要明显压过纵向才算", () => {
  // 横 80、纵 70：这是一次带斜度的竖滚，不该翻页
  assert.equal(swipeIntent(-80, 70), null);
  // 横 120、纵 40：这是一次横滑
  assert.equal(swipeIntent(-120, 40), "next");
});

test("向左滑 = 下一栏，向右滑 = 上一栏", () => {
  assert.equal(swipeIntent(-100, 0), "next");
  assert.equal(swipeIntent(100, 0), "previous");
});

test("非法数值不产生手势", () => {
  assert.equal(swipeIntent(Number.NaN, 0), null);
  assert.equal(swipeIntent(-100, Number.NaN), null);
});

test("AI左滑回转录，但转录右滑不往前跳", () => {
  assert.deepEqual([...PANE_ORDER], ["transcript", "aside"]);
  assert.equal(paneAfterSwipe("transcript", "next"), "aside");
  assert.equal(paneAfterSwipe("aside", "next"), "transcript");
  assert.equal(paneAfterSwipe("aside", "previous"), "transcript");
  assert.equal(paneAfterSwipe("transcript", "previous"), "transcript");
  assert.equal(paneAfterSwipe("transcript", null), "transcript");
});
