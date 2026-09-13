/**
 * 钉住「点在正文空白处该算哪一句」的几何（frontend/src/transcript/hitTest.ts）
 * 与保存冲突的识别（segmentUpdate.ts）。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { pickNearestRect, type SentenceRect } from "../src/transcript/hitTest.ts";
import { isSegmentConflict, SegmentConflictError } from "../src/transcript/segmentUpdate.ts";

/** 三行文字，每行两句。行高 28px。 */
const RECTS: SentenceRect[] = [
  { index: 0, top: 0, bottom: 28, left: 0, right: 120 },
  { index: 1, top: 0, bottom: 28, left: 120, right: 300 },
  { index: 2, top: 28, bottom: 56, left: 0, right: 200 },
  { index: 3, top: 28, bottom: 56, left: 200, right: 340 },
  { index: 4, top: 56, bottom: 84, left: 0, right: 90 },
];

test("点在句子里就是那一句", () => {
  assert.equal(pickNearestRect(RECTS, 60, 14), 0);
  assert.equal(pickNearestRect(RECTS, 250, 40), 3);
});

test("行末空白归**这一行**最后那一句，不是下一行开头那句", () => {
  // (420, 40) 落在第二行右侧的空白里。欧氏距离上第 4 句（下一行）更近，
  // 但用户点的是第二行的行末——答案必须是第 3 句。
  assert.equal(pickNearestRect(RECTS, 420, 40), 3);
});

test("行与行之间的行距归上下最近的那一句", () => {
  assert.equal(pickNearestRect(RECTS, 60, 27), 0);
  assert.equal(pickNearestRect(RECTS, 60, 29), 2);
});

test("段落上下的内边距（不在任何一行里）退回整体最近邻", () => {
  assert.equal(pickNearestRect(RECTS, 40, -20), 0);
  assert.equal(pickNearestRect(RECTS, 40, 200), 4);
});

test("没有句子就没有答案（空段落不该乱跳）", () => {
  assert.equal(pickNearestRect([], 10, 10), null);
});

test("保存冲突是一种可识别的错误，不是一句英文异常", () => {
  const error = new SegmentConflictError();
  assert.equal(isSegmentConflict(error), true);
  assert.equal(isSegmentConflict(new Error("boom")), false);
  assert.equal(isSegmentConflict(null), false);
  assert.match(error.message, /别处改过/);
});
