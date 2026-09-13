/**
 * 钉住阅读分段的三件事：优先级、稳定 key、播放跟随用的二分查找。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COLLAPSE_MIN_SENTENCES,
  collapsible,
  findSegmentAt,
  groupSegments,
  paragraphText,
  readingWeight,
  segmentStarts,
} from "../src/transcript/grouping.ts";
import type { Segment } from "../src/api/detail.ts";

/** 一条节奏均匀的假转录：每句 4 秒，句号收尾。 */
function makeSegments(count: number, step = 4): Segment[] {
  return Array.from({ length: count }, (_, i) => ({
    start: i * step,
    end: i * step + step - 0.2,
    text: `第${i}句话，这里是一段用来测试阅读分段的内容。`,
  }));
}

test("AI 语义断点优先于本地 DP", () => {
  const segments = makeSegments(30);
  const paragraphs = groupSegments(segments, [0, 7, 19]);
  assert.equal(paragraphs.length, 3);
  assert.deepEqual(
    paragraphs.map((p) => p.firstIndex),
    [0, 7, 19],
  );
  assert.equal(paragraphs[2]!.items.length, 30 - 19);
});

test("断点表不含 0 时补上首句，否则第一段会整段丢失", () => {
  const segments = makeSegments(12);
  const paragraphs = groupSegments(segments, [5]);
  assert.deepEqual(
    paragraphs.map((p) => p.firstIndex),
    [0, 5],
  );
  // 每一句都必须出现在某一段里，一句都不能漏。
  const covered = paragraphs.flatMap((p) => p.items.map((i) => i.index));
  assert.deepEqual(covered, [...Array(12).keys()]);
});

test("越界与重复的断点被丢掉，不会产生空段", () => {
  const segments = makeSegments(6);
  const paragraphs = groupSegments(segments, [0, 0, 3, 3, 99, -1]);
  assert.deepEqual(
    paragraphs.map((p) => p.firstIndex),
    [0, 3],
  );
});

test("没有断点时跑本地 DP，且覆盖全部句子、下标严格递增", () => {
  const segments = makeSegments(60);
  const paragraphs = groupSegments(segments, null);
  assert.ok(paragraphs.length > 1, "60 句 4 分钟应当分成多段");
  const covered = paragraphs.flatMap((p) => p.items.map((i) => i.index));
  assert.deepEqual(covered, [...Array(60).keys()]);
});

test("超过 6 秒的静默一定切段 —— 那是说话人换了话题的最强信号", () => {
  const segments: Segment[] = [
    { start: 0, end: 3, text: "前半段的最后一句话。" },
    { start: 30, end: 33, text: "隔了很久之后的第一句话。" },
  ];
  const paragraphs = groupSegments(segments, null);
  assert.equal(paragraphs.length, 2);
});

test("段落 key 绑在首句下标上：内容没变就不会换 key（审计 H3 的展开态靠它活）", () => {
  const segments = makeSegments(40);
  const first = groupSegments(segments, [0, 10, 25]);
  // 模拟一次轮询：任务对象换了新引用，但内容一模一样。
  const second = groupSegments(structuredClone(segments), [0, 10, 25]);
  assert.deepEqual(
    first.map((p) => p.key),
    second.map((p) => p.key),
  );
  assert.deepEqual(
    first.map((p) => p.key),
    ["p0", "p10", "p25"],
  );
});

test("段落长度与拼出来的正文长度一致（复制本段、导出对齐都靠它）", () => {
  const segments = makeSegments(20);
  const [paragraph] = groupSegments(segments, [0]);
  assert.ok(paragraph);
  assert.equal(paragraph.length, paragraphText(paragraph).length);
});

test("折叠只留给超长段：句数过阈值才给折叠入口", () => {
  // 上一版按字数判（280 字），实测 600 句的真实转录 38 段**全部**默认折叠，
  // 正文只露不到四成。现在按句数判，正常段落一段都不折。
  const normal = groupSegments(makeSegments(COLLAPSE_MIN_SENTENCES), [0])[0];
  assert.ok(normal);
  assert.equal(collapsible(normal), false, "刚好 20 句还算正常段落，不该折叠");

  const long = groupSegments(makeSegments(COLLAPSE_MIN_SENTENCES + 1), [0])[0];
  assert.ok(long);
  assert.equal(collapsible(long), true, "超过 20 句才是需要先收起来的超长段");
});

test("阅读权重：英文按词计并乘 2，否则英文段落会短得离谱", () => {
  assert.equal(readingWeight("一二三四"), 4);
  assert.equal(readingWeight("hello world"), 4);
  assert.equal(readingWeight(""), 0);
});

test("findSegmentAt：落在句子里、落在静默里、落在开头之前", () => {
  const starts = segmentStarts(makeSegments(5, 10)); // 0,10,20,30,40
  assert.equal(findSegmentAt(starts, -1), -1, "还没播到第一句");
  assert.equal(findSegmentAt(starts, 0), 0, "正好在第一句开头");
  assert.equal(findSegmentAt(starts, 9.99), 0);
  assert.equal(findSegmentAt(starts, 10), 1);
  assert.equal(findSegmentAt(starts, 44), 4, "落在最后一句里");
  assert.equal(findSegmentAt(starts, 9999), 4, "播过头了仍然停在最后一句");
  // 静默期（第一句 end=9.8 到第二句 start=10）沿用上一句，不让高亮闪断。
  assert.equal(findSegmentAt(starts, 9.9), 0);
  assert.equal(findSegmentAt([], 5), -1);
  assert.equal(findSegmentAt(starts, Number.NaN), -1);
});

test("空转录不会崩，也不产生空段落", () => {
  assert.deepEqual(groupSegments([], null), []);
  assert.deepEqual(groupSegments([], [0, 1, 2]), []);
});
