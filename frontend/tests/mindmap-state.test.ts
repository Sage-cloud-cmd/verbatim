/**
 * 钉住思维导图的状态判定与**串行保存队列**。
 *
 * 队列这一段是本批要修的那条已知缺陷（审计 A11）：旧实现每拖完一个节点就发一条
 * PATCH，而 `expected_mindmap_revision` 要等上一条的响应回来才更新，于是连拖三个
 * 节点会并发三条、共用同一个 revision，后两条必然 409 且被静默吞掉——用户拖了
 * 三下，只有第一下真的存进去。下面「三次快拖 = 两条 PATCH」那一条就是它的回归闸。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canAddOverlay,
  CHAPTERS_ONLY_HINT,
  deriveMindmapView,
  editChanged,
  IDLE_QUEUE,
  OVERLAY_LIMIT,
  OVERLAY_WARN_AT,
  overlaySnapshot,
  overlayUsage,
  prepareEdit,
  queueBusy,
  queueSave,
  queueSettle,
  snapshotCounts,
  TEXT_MAX,
  TITLE_MAX,
  type MindmapSnapshot,
} from "../src/mindmap/mindmapState.ts";
import { buildMindmapTree, type MindmapTree, type MindmapTreeNode } from "../src/mindmap/mindmapTree.ts";

const NOTES_TREE: MindmapTree = buildMindmapTree({
  title: "怎么选型",
  summary_md: "## 主干甲\n\n- 要点一 [00:10]\n- 要点二 [01:00]\n",
  summary_mode: "ai_or_edited",
  segments: [{ start: 0, end: 100, text: "开场" }],
  chapters: [],
});

const CHAPTER_TREE: MindmapTree = buildMindmapTree({
  title: "怎么选型",
  summary_md: "",
  summary_mode: "none",
  segments: [{ start: 0, end: 100, text: "开场" }],
  chapters: [{ title: "开场", start: 0, end: 100, summary: "" }],
});

const EMPTY_TREE: MindmapTree = { nodes: [], source: "chapters" };

/* ── 1. 面板状态 ───────────────────────────────────────────────────────── */

test("任务没成功时最优先 disabled：服务端那边 PATCH 也会 409", () => {
  for (const status of ["pending", "processing", "failed"]) {
    assert.equal(deriveMindmapView({ status }, NOTES_TREE, false).view, "disabled");
  }
  assert.equal(deriveMindmapView(null, NOTES_TREE, false).view, "disabled");
  assert.equal(deriveMindmapView(undefined, NOTES_TREE, false).view, "disabled");
});

test("构不出节点 = empty；只有章节 = chapters_only；有笔记树 = ready", () => {
  assert.equal(deriveMindmapView({ status: "success" }, EMPTY_TREE, false).view, "empty");
  const chapters = deriveMindmapView({ status: "success" }, CHAPTER_TREE, false);
  assert.equal(chapters.view, "chapters_only");
  // 降级必须如实说明自己是降级，不能让用户以为 AI 就总结出这几张卡。
  assert.equal(chapters.hint, CHAPTERS_ONLY_HINT);
  const ready = deriveMindmapView({ status: "success" }, NOTES_TREE, false);
  assert.equal(ready.view, "ready");
  assert.equal(ready.hint, null);
});

test("stale 是旗标不是第六种状态：图照常能用，只是要说一句改动没了", () => {
  const stale = deriveMindmapView({ status: "success" }, NOTES_TREE, true);
  assert.equal(stale.view, "ready");
  assert.equal(stale.stale, true);
  // 任务本身没成功时谈不上覆盖层作废。
  assert.equal(deriveMindmapView({ status: "failed" }, NOTES_TREE, true).stale, false);
});

/* ── 2. 200 条上限 ─────────────────────────────────────────────────────── */

test("不到 150 条一个字都不说；到了就报数；满了要说清后果", () => {
  assert.equal(overlayUsage({ nodes: 3, positions: 12 }).message, null);
  const warn = overlayUsage({ nodes: OVERLAY_WARN_AT, positions: 0 });
  assert.equal(warn.warn, true);
  assert.equal(warn.full, false);
  assert.equal(warn.message, `已自定义 ${OVERLAY_WARN_AT}/${OVERLAY_LIMIT}`);
  const full = overlayUsage({ nodes: 0, positions: OVERLAY_LIMIT });
  assert.equal(full.full, true);
  assert.match(String(full.message), /上限 200/);
  // 报的是更满的那一张表——先撞墙的就是它。
  assert.equal(overlayUsage({ nodes: 12, positions: 180 }).used, 180);
});

test("已经改过的那个节点永远还能再改一次（覆盖不是新增）", () => {
  const full = { nodes: OVERLAY_LIMIT, positions: OVERLAY_LIMIT };
  assert.equal(canAddOverlay(full, "nodes", true), true);
  assert.equal(canAddOverlay(full, "nodes", false), false);
  assert.equal(canAddOverlay(full, "positions", false), false);
  assert.equal(canAddOverlay({ nodes: 1, positions: 1 }, "positions", false), true);
});

test("取快照时剔除已经不存在的节点 id，并按服务端上限截断", () => {
  const long = "标".repeat(120);
  const snapshot = overlaySnapshot(
    new Map([
      ["root", { label: long, text: "正" }],
      ["p999", { label: "不存在了", text: "" }],
    ]),
    new Map([
      ["root", { dx: 1, dy: 2 }],
      ["t999", { dx: 3, dy: 4 }],
    ]),
    NOTES_TREE.nodes,
  );
  assert.deepEqual(Object.keys(snapshot.nodes), ["root"]);
  assert.deepEqual(Object.keys(snapshot.positions), ["root"]);
  assert.equal(snapshot.nodes["root"]?.label.length, TITLE_MAX);
  assert.deepEqual(snapshotCounts(snapshot), { nodes: 1, positions: 1 });
});

/* ── 3. 串行保存队列 ───────────────────────────────────────────────────── */

function snap(tag: string): MindmapSnapshot {
  return { nodes: {}, positions: { root: { dx: tag.length, dy: 0 } } };
}

test("三次快速拖动 → 两条 PATCH，第二条带的是合并后的最新那一份", () => {
  const first = snap("a");
  const second = snap("bb");
  const third = snap("ccc");

  // 第一次：队列空，立刻发。
  let step = queueSave(IDLE_QUEUE, first);
  assert.equal(step.send, first);
  const sent: MindmapSnapshot[] = [first];

  // 第二、三次：有一条在飞，只进 pending 槽，一条请求都不发。
  step = queueSave(step.queue, second);
  assert.equal(step.send, null);
  step = queueSave(step.queue, third);
  assert.equal(step.send, null);
  // **合并**而不是排队：快照是全量的，后来者天然包含前一次的内容。
  assert.equal(step.queue.pending, third);

  // 第一条落定：把合并后的那一份发出去。
  step = queueSettle(step.queue, "ok");
  assert.equal(step.send, third);
  if (step.send) sent.push(step.send);

  // 第二条落定：没有待发的了，队列回到空闲。
  step = queueSettle(step.queue, "ok");
  assert.equal(step.send, null);
  assert.deepEqual(step.queue, IDLE_QUEUE);

  assert.equal(sent.length, 2, "三次拖动只应该产生两条 PATCH");
  assert.equal(sent[1], third);
});

test("同一时刻只有一条在飞：入队时已有 inFlight 就绝不再发", () => {
  const step = queueSave(IDLE_QUEUE, snap("a"));
  assert.ok(step.queue.inFlight);
  for (const tag of ["b", "c", "d", "e"]) {
    assert.equal(queueSave(step.queue, snap(tag)).send, null);
  }
});

test("409：整个队列清空并标记需刷新，不留一条永远发不出去的请求", () => {
  let step = queueSave(IDLE_QUEUE, snap("a"));
  step = queueSave(step.queue, snap("bb"));
  assert.ok(step.queue.pending);

  step = queueSettle(step.queue, "conflict");
  assert.equal(step.send, null, "撞了 409 之后再发只会再吃一个 409");
  assert.equal(step.queue.inFlight, null);
  assert.equal(step.queue.pending, null);
  assert.equal(step.queue.needsRefresh, true);
  assert.equal(queueBusy(step.queue), false);
});

test("网络错误：内容还在，标记可重试；不自动重发，免得撞成重试风暴", () => {
  let step = queueSave(IDLE_QUEUE, snap("a"));
  step = queueSave(step.queue, snap("bb"));
  step = queueSettle(step.queue, "error");
  assert.equal(step.send, null);
  assert.equal(step.queue.failed, true);
  assert.equal(step.queue.needsRefresh, false);
});

test("queueBusy 说的是「还有东西没落地」", () => {
  assert.equal(queueBusy(IDLE_QUEUE), false);
  const step = queueSave(IDLE_QUEUE, snap("a"));
  assert.equal(queueBusy(step.queue), true);
  assert.equal(queueBusy(queueSettle(step.queue, "ok").queue), false);
});

/* ── 4. 编辑值 ─────────────────────────────────────────────────────────── */

test("标题空了不许提交：服务端 min_length=1，等它 422 太晚了", () => {
  assert.equal(prepareEdit({ label: "   ", text: "有正文" }).empty, true);
  assert.equal(prepareEdit({ label: "有标题", text: "" }).empty, false);
});

test("超长按服务端上限截断，并且如实说一句「截断了」", () => {
  const outcome = prepareEdit({ label: "标".repeat(200), text: "文".repeat(5000) });
  assert.equal(outcome.value.label.length, TITLE_MAX);
  assert.equal(outcome.value.text.length, TEXT_MAX);
  assert.equal(outcome.truncated, true);
  assert.equal(prepareEdit({ label: "短", text: "短" }).truncated, false);
});

test("归一化：不间断空格换成普通空格，标题里的换行压成一行", () => {
  const outcome = prepareEdit({ label: " 甲 乙 \n丙 ", text: "上\n\n\n\n下" });
  assert.equal(outcome.value.label, "甲 乙 丙");
  assert.equal(outcome.value.text, "上\n\n下");
});

test("没改过就不写覆盖层、不发请求", () => {
  const node = NOTES_TREE.nodes[0] as MindmapTreeNode;
  assert.equal(editChanged(node, { label: node.label, text: node.text }), false);
  assert.equal(editChanged(node, { label: `${node.label}!`, text: node.text }), true);
  assert.equal(editChanged(node, { label: node.label, text: `${node.text}!` }), true);
});
