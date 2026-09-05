/**
 * 钉住转录内搜索的纯数据层。
 *
 * 这些是老实现里靠 DOM 才能验的东西（TreeWalker + `<mark>` 就地替换），
 * 现在它们是纯函数，因此「命中在第几个字」「大小写怎么折」「循环步进」
 * 全都可以在没有浏览器的情况下钉死。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  collectHits,
  findMatches,
  hitCountLabel,
  hitKey,
  splitMatches,
  stepHit,
} from "../src/transcript/search.ts";

test("同一行里的多处命中按位置升序，且不重叠", () => {
  assert.deepEqual(findMatches("aaaa", "aa"), [0, 2]);
  assert.deepEqual(findMatches("转录转录转录", "转录"), [0, 2, 4]);
});

test("大小写不敏感", () => {
  assert.deepEqual(findMatches("Hello World", "world"), [6]);
  assert.deepEqual(findMatches("hello WORLD", "World"), [6]);
});

test("小写化改变长度时退回大小写敏感，不能标错位置", () => {
  // 土耳其语大写 İ 的 toLowerCase 是两个码元（i + U+0307），
  // 用小写串的下标换算回原文就会错位。宁可少认一个大小写变体。
  const text = "İstanbul istanbul";
  const matches = findMatches(text, "istanbul");
  // 只应命中原文里真正小写的那一处（下标 9），而不是被折出来的那一处。
  assert.deepEqual(matches, [9]);
  assert.equal(text.slice(9, 9 + 8), "istanbul");
});

test("空查询与空文本都不产生命中", () => {
  assert.deepEqual(findMatches("有内容", ""), []);
  assert.deepEqual(findMatches("", "查询"), []);
  assert.deepEqual(collectHits(["一", "二"], "   "), []);
});

test("命中按「行序 → 行内位置」排列，这就是 ‹ › 的遍历顺序", () => {
  const rows = ["找不到", "这里有一个词", "词在开头，词又出现一次"];
  const hits = collectHits(rows, "词");
  assert.deepEqual(hits, [
    { row: 1, offset: 5 },
    { row: 2, offset: 0 },
    { row: 2, offset: 5 },
  ]);
  assert.equal(hitKey(hits[1]!), "2:0");
});

test("splitMatches 切出的片段能原样拼回去，offset 与命中坐标一致", () => {
  const text = "把转录里的转录找出来";
  const pieces = splitMatches(text, "转录");
  assert.equal(pieces.map((piece) => piece.text).join(""), text);
  const hits = pieces.filter((piece) => piece.hit).map((piece) => piece.offset);
  assert.deepEqual(hits, findMatches(text, "转录"));
});

test("没有命中时 splitMatches 只返回整段，渲染层据此不套任何包装", () => {
  const pieces = splitMatches("一段普通的文字", "找不到");
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0]!.hit, false);
  assert.equal(pieces[0]!.text, "一段普通的文字");
});

test("命中片段的 text 取自原文而不是小写串，大小写原样保留", () => {
  const pieces = splitMatches("Hello World", "world");
  const hit = pieces.find((piece) => piece.hit);
  assert.equal(hit?.text, "World");
});

test("stepHit 循环步进：Enter 到末尾回到第一处，Shift+Enter 反之", () => {
  assert.equal(stepHit(0, 1, 3), 1);
  assert.equal(stepHit(2, 1, 3), 0);
  assert.equal(stepHit(0, -1, 3), 2);
  // 还没有落点时，Enter 去第一处、Shift+Enter 去最后一处。
  assert.equal(stepHit(-1, 1, 3), 0);
  assert.equal(stepHit(-1, -1, 3), 2);
  assert.equal(stepHit(0, 1, 0), -1);
});

test("计数文案：0 处说「无匹配」，不显示 0/0", () => {
  assert.equal(hitCountLabel(-1, 0), "无匹配");
  assert.equal(hitCountLabel(0, 18), "1/18");
  assert.equal(hitCountLabel(17, 18), "18/18");
});
