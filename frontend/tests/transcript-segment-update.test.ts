/**
 * 钉住片段编辑的**级联失效回写**。
 *
 * 这是本批最容易悄悄跑偏的一条：漏接一个字段不会有任何报错，
 * 用户只会看到「第一次保存成功，第二次保存 409」，或者「笔记还在，但它讲的是
 * 已经被我改掉的那句话」。所以这里用一个**两次连续写**的场景做断言，
 * 而不是逐字段比对——后者改个字段名就得跟着改测试，前者钉的是行为。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  describeCascade,
  segmentUpdatePatch,
} from "../src/transcript/segmentUpdate.ts";
import type { Segment, SegmentUpdateResult } from "../src/api/detail.ts";

const before: Segment[] = [
  { start: 0, end: 3, text: "第一句" },
  { start: 3, end: 6, text: "第二句" },
  { start: 6, end: 9, text: "第三句" },
];

/** 服务端对一次片段编辑的真实响应形状（core.py 会清空全部派生内容）。 */
function serverResponse(overrides: Partial<SegmentUpdateResult> = {}): SegmentUpdateResult {
  return {
    segment: { start: 3, end: 6, text: "改过的第二句" },
    translations: ["", "", ""],
    translation_lang: null,
    translation_generation: null,
    translation_visible: false,
    paragraphs: [],
    summary_md: "",
    chapters: [],
    mindmap: {},
    updated_at: "2026-09-04T10:00:00Z",
    content_revision: 8,
    mindmap_revision: 3,
    mindmap_source_signature: "0".repeat(24),
    summary_mode: "none",
    ...overrides,
  };
}

test("被编辑的那一句换成服务端返回的版本，其余原样", () => {
  const patch = segmentUpdatePatch(before, 1, serverResponse());
  assert.deepEqual(patch.segments, [
    { start: 0, end: 3, text: "第一句" },
    { start: 3, end: 6, text: "改过的第二句" },
    { start: 6, end: 9, text: "第三句" },
  ]);
});

test("不就地修改传进来的数组 —— 它是 React Query 缓存里的那一份", () => {
  const snapshot = structuredClone(before);
  segmentUpdatePatch(before, 1, serverResponse());
  assert.deepEqual(before, snapshot);
});

test("4 把乐观锁全部透传：连续两次写不会撞 409", () => {
  const response = serverResponse({ content_revision: 8 });
  const patch = segmentUpdatePatch(before, 1, response);

  // 本地任务对象合并补丁后，下一次写操作要用的锁值就是服务端刚给的那一个。
  const task = { ...{ content_revision: 7, mindmap_revision: 2 }, ...patch };
  assert.equal(task.content_revision, 8, "content_revision 没跟上就必然 409");
  assert.equal(task.mindmap_revision, 3);
  assert.equal(task.mindmap_source_signature, "0".repeat(24));
  assert.equal(task.summary_mode, "none");

  // 再编辑一次：拿到的仍是最新一版的锁。
  const second = segmentUpdatePatch(
    patch.segments!,
    2,
    serverResponse({ content_revision: 9, segment: { start: 6, end: 9, text: "第三句改了" } }),
  );
  assert.equal(second.content_revision, 9);
  assert.equal(second.segments![2]!.text, "第三句改了");
  assert.equal(second.segments![1]!.text, "改过的第二句", "上一次的编辑必须还在");
});

test("被清空的派生内容整体接住，不留一份已经作废的笔记", () => {
  const patch = segmentUpdatePatch(before, 0, serverResponse());
  assert.deepEqual(patch.paragraphs, []);
  assert.equal(patch.summary_md, "");
  assert.deepEqual(patch.chapters, []);
  assert.deepEqual(patch.mindmap, {});
  assert.deepEqual(patch.translations, ["", "", ""]);
  assert.equal(patch.translation_lang, null);
  assert.equal(patch.translation_visible, false);
  assert.equal(patch.updated_at, "2026-09-04T10:00:00Z");
});

test("越界下标不会往数组尾巴上追加一条幽灵片段", () => {
  const patch = segmentUpdatePatch(before, 99, serverResponse());
  assert.equal(patch.segments!.length, 3);
});

test("提示语只列真的被清掉的东西", () => {
  assert.match(describeCascade(serverResponse()), /AI 笔记/);
  assert.match(describeCascade(serverResponse()), /章节/);

  const kept = serverResponse({
    summary_md: "# 还在",
    chapters: [{ title: "一", start: 0, end: 9, summary: "" }],
    paragraphs: [0],
    translations: ["译文", "", ""],
  });
  assert.equal(describeCascade(kept), "转录内容已更新");
});
