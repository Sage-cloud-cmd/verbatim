/**
 * 钉住思维导图的构树。
 *
 * 树不是后端给的：服务端只存一层按 id 索引的覆盖层，节点本身是前端从
 * `summary_md` 现场解析出来的。于是有两件事错了不会报错、只会悄悄跑偏：
 *
 *   1. **id 方案**（root / t{n} / b{n} / p{n}）。改一个前缀，用户此前保存的
 *      全部标题改写和位置偏移立刻对不上——界面看起来一切正常，只是"编辑没了"。
 *   2. **`local_fallback` 跳过笔记**。那份 summary_md 是 AI 不可用时的机械稿，
 *      拿它构树等于把低质量输入放大成一屏节点。这是产品决定，不是遗漏。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyOverlay,
  buildMindmapTree,
  chapterTree,
  evenlyPick,
  inferKind,
  notesTree,
  timeOf,
  treeSummaryLabel,
  visibleNodes,
  type MindmapTaskFacts,
} from "../src/mindmap/mindmapTree.ts";

/** 一份「像真的」的 AI 笔记：主干 / 分支 / 列表 / 表格 / 段落 / [mm:ss] 齐全。 */
const RICH_NOTES = `# 内容总结

这条视频讲了怎么选型，以及三个常见的坑。

## 选型框架

先建立判断标准，再看具体产品。

### 三个维度

- 成本：先看单价与调用量 [01:05]
- **能力边界**：模型到底能做什么 [02:30]
- 规范：输出格式要稳定

### 两个方案的对比

| 方案 | 成本 | 上手难度 |
| --- | --- | --- |
| 方案 A | 低 | 快 |
| 方案 B | 高 | 慢 |

## 避坑清单

- 不要一上来就调参 [12:30]
- 避免只看单点评测 [13:10]

## 最后的建议

选定之后先跑两周，再决定要不要换。
`;

function task(patch: Partial<MindmapTaskFacts> = {}): MindmapTaskFacts {
  return {
    title: "怎么选型",
    summary_md: RICH_NOTES,
    summary_mode: "ai_or_edited",
    segments: [
      { start: 0, end: 60, text: "开场" },
      { start: 60, end: 150, text: "成本" },
      { start: 150, end: 700, text: "能力" },
      { start: 700, end: 800, text: "坑" },
      { start: 800, end: 900, text: "建议" },
    ],
    chapters: [],
    ...patch,
  };
}

/* ── 1. 典型笔记 ───────────────────────────────────────────────────────── */

test("典型笔记：主干 / 分支 / 列表 / 表格 / 段落 全部进树，且 id 方案不变", () => {
  const nodes = notesTree(task());
  assert.ok(nodes, "这份笔记应该能解析出一棵树");

  // id 方案：服务端的覆盖层按它索引，改前缀等于把用户此前的编辑全部作废。
  assert.equal(nodes[0]?.id, "root");
  const ids = nodes.map((node) => node.id);
  assert.ok(ids.every((id) => /^(root|t\d+|b\d+|p\d+)$/.test(id)), ids.join(","));

  const trunks = nodes.filter((node) => node.type === "trunk");
  assert.deepEqual(
    trunks.map((node) => node.label),
    ["选型框架", "避坑清单", "最后的建议"],
  );
  assert.deepEqual(
    trunks.map((node) => node.id),
    ["t0", "t1", "t2"],
  );

  const branches = nodes.filter((node) => node.type === "branch");
  assert.deepEqual(
    branches.map((node) => [node.id, node.label, node.parent]),
    [
      ["b0", "三个维度", "t0"],
      ["b1", "两个方案的对比", "t0"],
    ],
  );

  // 列表项：加粗前缀、「标题：正文」两种写法都要拆出 label。
  const points = nodes.filter((node) => node.type === "point");
  const byLabel = new Map(points.map((node) => [node.label, node]));
  assert.ok(byLabel.has("成本"), [...byLabel.keys()].join(" / "));
  assert.ok(byLabel.has("能力边界"));
  assert.equal(byLabel.get("成本")?.parent, "b0");

  // 表格：每一行一个节点，其余各列拼成「列名：值」，不是被静默丢掉。
  const table = points.filter((node) => node.kind === "对比");
  assert.deepEqual(
    table.map((node) => node.label),
    ["方案 A", "方案 B"],
  );
  assert.equal(table[0]?.text, "成本：低；上手难度：快");
  assert.equal(table[0]?.parent, "b1");

  // 「内容总结」段落写进根节点；普通段落写进它所属的主干/分支。
  assert.match(String(nodes[0]?.text), /这条视频讲了怎么选型/);
  assert.match(String(trunks[0]?.text), /先建立判断标准/);
  assert.match(String(trunks[2]?.text), /选定之后先跑两周/);
});

test("时间戳两步回填：父节点取子孙里最早的，仍为空的按文档顺序向前填", () => {
  const nodes = notesTree(task());
  assert.ok(nodes);
  const byId = new Map(nodes.map((node) => [node.id, node]));

  // ① 列表项自己的时间。
  assert.equal(nodes.find((node) => node.label === "成本")?.time, 65);
  assert.equal(nodes.find((node) => node.label === "能力边界")?.time, 150);
  // ② 主干没有时间戳，取子孙里最早的那一个（不是 0——那会让点主干跳回片头）。
  assert.equal(byId.get("t0")?.time, 65);
  assert.equal(byId.get("t1")?.time, 750);
  // ③ 表格行没有时间戳，按文档顺序继承上一个已知时间。
  assert.equal(nodes.find((node) => node.label === "方案 A")?.time, 150);

  // segmentIndex 是「起点不晚于该时刻」的最后一段。
  assert.equal(byId.get("t0")?.segmentIndex, 1);
  assert.equal(byId.get("t1")?.segmentIndex, 3);
});

test("完全没有时间戳的笔记：全部落在 0，不产生 NaN 或 null", () => {
  const nodes = notesTree(
    task({ summary_md: "## 一个主干\n\n- 要点甲\n- 要点乙\n- 要点丙\n" }),
  );
  assert.ok(nodes);
  for (const node of nodes) {
    assert.equal(typeof node.time, "number");
    assert.equal(node.time, 0);
    assert.equal(typeof node.segmentIndex, "number");
  }
});

test("主题正文的明确时间优先于子节点时间，00:00 不会被当成缺失", () => {
  const nodes = notesTree(task({ summary_md: `# 系统学习导图
## 主题 1
围绕目标、证据与约束理解系统。[00:00]
### 分支 1
方法的完整介绍。[01:05]
- 对比方法 [00:05]
## 主题 2
稍后的总结。[02:30]
- 回顾开场 [00:18]` }));
  assert.ok(nodes);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  assert.deepEqual(nodes.map((node) => node.id), ["root", "t0", "t1", "b0", "p0", "t2", "p1"]);
  assert.equal(byId.get("t1")?.time, 0);
  assert.equal(byId.get("b0")?.time, 65);
  assert.equal(byId.get("b0")?.segmentIndex, 1);
  assert.equal(byId.get("t2")?.time, 150);
  assert.equal(byId.get("p0")?.time, 5);
});

test("标题时间作为跳转依据并从标题清理，正文和子节点不能覆盖它", () => {
  const nodes = notesTree(task({ summary_md: `## 主干：技术选型 [02:30]
先回顾成本。[01:05]
### 分支：约束（03:00）
- 回顾基础 [00:05]` }));
  assert.ok(nodes);
  assert.equal(nodes.find((node) => node.id === "t0")?.label, "技术选型");
  assert.equal(nodes.find((node) => node.id === "t0")?.time, 150);
  assert.equal(nodes.find((node) => node.id === "b0")?.label, "约束");
  assert.equal(nodes.find((node) => node.id === "b0")?.time, 180);
});

test("分隔线与模型交互标签不会进入节点内容或生成多余节点", () => {
  const nodes = notesTree(task({ summary_md: `## 主题
正文第一段。
---
正文第二段。
* * *
### 分支
分支说明。
___
- 有用的要点 [00:05]
<ElicitationsGroup title="继续探索">
<Elicitation title="下一步" prompt="伪正文 [12:00]" />
</ElicitationsGroup>` }));
  assert.ok(nodes);
  // The old parser assigned p0 to the spaced rule. Keep p1 for the real point
  // so an existing saved edit cannot move onto a different node.
  assert.deepEqual(nodes.map((node) => node.id), ["root", "t0", "b0", "p1"]);
  assert.equal(nodes.find((node) => node.id === "t0")?.text, "正文第一段\n正文第二段");
  assert.equal(nodes.find((node) => node.id === "b0")?.text, "分支说明");
  assert.ok(nodes.every((node) => !/Elicitation|---|___|\* \* \*/.test(node.text)));
  assert.equal(nodes.find((node) => node.id === "b0")?.time, 5);
});

test("空笔记 / 结构太薄：notesTree 返回 null，交给降级", () => {
  assert.equal(notesTree(task({ summary_md: "" })), null);
  assert.equal(notesTree(task({ summary_md: "   \n\n " })), null);
  // 只有一个标题、连一条要点都没有 —— 两个节点撑不起一张图。
  assert.equal(notesTree(task({ summary_md: "## 只有一行标题" })), null);
});

test("childCount 与 originalLabel/originalText 都补齐了", () => {
  const nodes = notesTree(task());
  assert.ok(nodes);
  const root = nodes[0];
  assert.equal(root?.childCount, 3);
  assert.ok(nodes.every((node) => node.originalLabel === node.label));
  assert.ok(nodes.every((node) => node.originalText === node.text));
});

/* ── 2. 降级：章节树 ───────────────────────────────────────────────────── */

test("local_fallback 刻意跳过笔记，直接走章节树", () => {
  const chapters = [
    { title: "开场", start: 0, end: 100, summary: "打招呼" },
    { title: "正题", start: 100, end: 400, summary: "讲选型" },
  ];
  const built = buildMindmapTree(task({ summary_mode: "local_fallback", chapters }));
  assert.equal(built.source, "chapters");
  assert.deepEqual(
    built.nodes.filter((node) => node.type === "trunk").map((node) => node.label),
    ["开场", "正题"],
  );
  // 同一份笔记，只要不是 local_fallback 就走笔记树。
  assert.equal(buildMindmapTree(task({ chapters })).source, "notes");
});

test("章节超过 10 个会抽稀到 10，且首尾一定在里面", () => {
  const chapters = Array.from({ length: 12 }, (_, index) => ({
    title: `第 ${index + 1} 章`,
    start: index * 100,
    end: index * 100 + 100,
    summary: "",
  }));
  const nodes = chapterTree(task({ summary_md: "", chapters }));
  const trunks = nodes.filter((node) => node.type === "trunk");
  assert.equal(trunks.length, 10);
  assert.equal(trunks[0]?.label, "第 1 章");
  assert.equal(trunks[9]?.label, "第 12 章");
  assert.deepEqual(evenlyPick([1, 2, 3], 10), [1, 2, 3]);
});

test("章节树只有一层，角标是「章节」而不是编出来的论证角色", () => {
  const nodes = chapterTree(
    task({ summary_md: "", chapters: [{ title: "开场", start: 0, end: 10, summary: "打招呼" }] }),
  );
  assert.deepEqual(
    nodes.map((node) => [node.id, node.type, node.kind]),
    [
      ["root", "root", "主线"],
      ["t0", "trunk", "章节"],
    ],
  );
});

test("既没有笔记也没有片段：一个节点都构不出来", () => {
  const built = buildMindmapTree({ title: "空的", summary_md: "", segments: [], chapters: [] });
  assert.deepEqual(built.nodes, []);
  assert.equal(buildMindmapTree(null).nodes.length, 0);
});

/* ── 3. 覆盖层 ─────────────────────────────────────────────────────────── */

const SIGNATURE = "a1b2c3d4e5f6a7b8c9d0e1f2";

test("签名一致：覆盖层套上去，原始文案仍留在 originalLabel/originalText", () => {
  const nodes = notesTree(task());
  assert.ok(nodes);
  const result = applyOverlay(
    nodes,
    {
      source_signature: SIGNATURE,
      nodes: { t0: { label: "我改过的主干", text: "完整解释。" } },
      positions: { t0: { dx: 120, dy: -40 } },
    },
    SIGNATURE,
  );
  assert.equal(result.discarded, false);
  const t0 = result.nodes.find((node) => node.id === "t0");
  assert.equal(t0?.label, "我改过的主干");
  assert.equal(t0?.text, "完整解释。");
  assert.equal(t0?.originalLabel, "选型框架");
  assert.deepEqual(result.positions.get("t0"), { dx: 120, dy: -40 });
});

test("签名不一致：整层丢弃并如实报告，而不是「尽力保住几条」", () => {
  const nodes = notesTree(task());
  assert.ok(nodes);
  const result = applyOverlay(
    nodes,
    {
      source_signature: "ffffffffffffffffffffffff",
      nodes: { t0: { label: "旧笔记里的标题", text: "" } },
      positions: { t0: { dx: 10, dy: 10 } },
    },
    SIGNATURE,
  );
  assert.equal(result.discarded, true);
  assert.equal(result.overrides.size, 0);
  assert.equal(result.positions.size, 0);
  assert.equal(result.nodes.find((node) => node.id === "t0")?.label, "选型框架");
});

test("覆盖层里指向不存在的 id 的条目直接忽略（笔记结构变了，节点少了几个）", () => {
  const nodes = notesTree(task());
  assert.ok(nodes);
  const result = applyOverlay(
    nodes,
    {
      source_signature: SIGNATURE,
      nodes: { t0: { label: "还在", text: "" }, p999: { label: "已经没有这个节点", text: "" } },
      positions: { b0: { dx: 1, dy: 2 }, t999: { dx: 3, dy: 4 } },
    },
    SIGNATURE,
  );
  assert.deepEqual([...result.overrides.keys()], ["t0"]);
  assert.deepEqual([...result.positions.keys()], ["b0"]);
});

test("覆盖层是空的 / 没有签名：不算丢弃，也不改任何东西", () => {
  const nodes = notesTree(task());
  assert.ok(nodes);
  const empty = applyOverlay(nodes, {}, SIGNATURE);
  assert.equal(empty.discarded, false);
  assert.equal(empty.overrides.size, 0);
  assert.equal(applyOverlay(nodes, undefined, SIGNATURE).discarded, false);
});

/* ── 4. 小工具 ─────────────────────────────────────────────────────────── */

test("timeOf 认 [mm:ss] 与 [hh:mm:ss]，也认没有方括号的写法", () => {
  assert.equal(timeOf("[01:05] 成本"), 65);
  assert.equal(timeOf("要点（12:30）"), 750);
  assert.equal(timeOf("[01:02:03]"), 3723);
  assert.equal(timeOf("没有时间"), null);
});

test("inferKind 只认标题里真的写出来的结构词", () => {
  assert.equal(inferKind("避坑清单"), "避坑");
  assert.equal(inferKind("三个维度"), "维度");
  assert.equal(inferKind("第一步"), "步骤");
  assert.equal(inferKind("随便一句话"), "要点");
});

test("visibleNodes：折叠一个节点，它自己还在，子树整个不见", () => {
  const nodes = notesTree(task());
  assert.ok(nodes);
  const all = visibleNodes(nodes, new Set());
  assert.equal(all.length, nodes.length);
  const folded = visibleNodes(nodes, new Set(["t0"]));
  assert.ok(folded.some((node) => node.id === "t0"));
  assert.ok(!folded.some((node) => node.parent === "t0"));
  assert.ok(folded.length < all.length);
  assert.deepEqual(visibleNodes([], new Set()), []);
});

test("面板头那行结构说明按来源换说法", () => {
  const notes = buildMindmapTree(task());
  assert.match(treeSummaryLabel(notes), /主干 · .* 分支 · .* 要点/);
  const chapters = buildMindmapTree(
    task({ summary_md: "", chapters: [{ title: "开场", start: 0, end: 1, summary: "" }] }),
  );
  assert.equal(treeSummaryLabel(chapters), "1 个章节");
});
