/**
 * 思维导图的**状态判定与保存队列**。纯函数、无 React、无 DOM。
 *
 * 两件事收在这里：
 *
 * ── 1. 面板此刻该长什么样 ───────────────────────────────────────────────
 * 与 notes/notesState.ts 同一条纪律：判定顺序本身就是产品决策，写一次、测一次，
 * 界面只 switch 一次。
 *
 * ── 2. 保存必须串行 ─────────────────────────────────────────────────────
 * 这是本批要修的那条已知缺陷（审计 A11）。旧实现每拖完一个节点就 `persistMindmap()`
 * 一次，而 `expected_mindmap_revision` 取自 `state.task`——那份任务对象要等
 * **上一个** PATCH 的响应回来才更新。于是连拖三个节点会并发发出三条 PATCH，
 * 三条带着同一个 revision，后两条必然 409「知识图已在其他页面修改」，而且旧代码
 * 把它 toast 成一句红字就算了：用户拖了三下，只有第一下真的存进去。
 *
 * 修法不是「加锁重试」，而是**合并**：PATCH 的请求体本来就是整份覆盖层的快照
 * （nodes + positions 两张全量表），所以后一次快照天然包含前一次的内容。
 * 同一时刻只允许一条在飞，飞的期间来的改动全部合并成**一份**待发快照，
 * 落定后再发那一份。三次快速拖动 = 两条 PATCH，第二条带着三次拖动的结果。
 */
import type { MindmapTree, MindmapTreeNode, OverlayNode, OverlayPosition } from "./mindmapTree";

/* ── 1. 面板状态 ───────────────────────────────────────────────────────── */

export type MindmapView =
  /** 任务没成功（排队 / 处理中 / 失败）：服务端也会 409，界面先不给入口。 */
  | "disabled"
  /** 连章节都没有，构不出任何节点。 */
  | "empty"
  /** 只有章节树：没有 AI 笔记，能看结构但看不到要点。 */
  | "chapters_only"
  /** 笔记树在手。 */
  | "ready";

export interface MindmapViewState {
  view: MindmapView;
  /**
   * 服务端存着一份覆盖层，但它属于**旧笔记**，这次整体丢弃了。
   *
   * 刻意做成旗标而不是第六种互斥状态：图本身照常可用，用户只是需要知道
   * 「你之前改的标题和拖的位置没了，因为笔记变了」。做成状态就得在那一屏
   * 里把图藏起来，那反而是把可用的东西拿走。
   */
  stale: boolean;
  /** 需要常驻在面板头下面的一行说明；没有就是 null。 */
  hint: string | null;
}

export const CHAPTERS_ONLY_HINT = "生成 AI 笔记后可获得完整知识结构";
export const STALE_HINT = "笔记已更新，导图已按新内容重建";
export const DISABLED_HINT = "转录完成后，系统会在这里整理整条视频的知识结构";
export const EMPTY_HINT = "这条任务没有可用的章节或笔记，暂无节点";

export interface MindmapTaskFactsForView {
  status: string;
}

/**
 * 面板状态。顺序即产品决策：
 *
 *   1. `disabled` 最优先 —— 任务没成功时服务端的 PATCH 也会 409
 *      「任务尚未成功，不能编辑思维导图」。先不给一张能拖能改、但存不进去的图。
 *   2. `empty` 次之 —— 连一个节点都构不出来（没有 segments，也没有 chapters）。
 *   3. `chapters_only` 在 `ready` 之前 —— 两者都「有图」，但章节树必须如实说明
 *      自己只是降级：它一层、没有要点，用户看到八张卡片会以为 AI 就总结出这些。
 */
export function deriveMindmapView(
  task: MindmapTaskFactsForView | null | undefined,
  tree: MindmapTree,
  overlayDiscarded: boolean,
): MindmapViewState {
  if (!task || task.status !== "success") {
    return { view: "disabled", stale: false, hint: DISABLED_HINT };
  }
  if (!tree.nodes.length) {
    return { view: "empty", stale: false, hint: EMPTY_HINT };
  }
  if (tree.source === "chapters") {
    return { view: "chapters_only", stale: overlayDiscarded, hint: CHAPTERS_ONLY_HINT };
  }
  return { view: "ready", stale: overlayDiscarded, hint: null };
}

/* ── 2. 覆盖层额度 ─────────────────────────────────────────────────────── */

/** 服务端 schema：nodes / positions 各自最多 200 条（api/schemas.py）。 */
export const OVERLAY_LIMIT = 200;
/** 到这个数就开始在面板头上报数，让用户在撞墙前先看见。 */
export const OVERLAY_WARN_AT = 150;
/** 服务端 MindmapNodeInput 的字段上限，与 schemas.py 逐字一致。 */
export const TITLE_MAX = 80;
export const TEXT_MAX = 4000;

export interface OverlayCounts {
  nodes: number;
  positions: number;
}

export interface OverlayUsage {
  /** 两张表里更满的那一张的条数——先撞上限的就是它。 */
  used: number;
  limit: number;
  /** 该在面板头上报数了。 */
  warn: boolean;
  /** 已经满了，再改**新**节点会被服务端 422 挡回来。 */
  full: boolean;
  message: string | null;
}

export function overlayUsage(counts: OverlayCounts): OverlayUsage {
  const used = Math.max(counts.nodes, counts.positions);
  const full = counts.nodes >= OVERLAY_LIMIT || counts.positions >= OVERLAY_LIMIT;
  const warn = used >= OVERLAY_WARN_AT;
  return {
    used,
    limit: OVERLAY_LIMIT,
    warn,
    full,
    message: full
      ? `自定义已达上限 ${OVERLAY_LIMIT} 条，新的修改不会被保存；先改回几个节点或用「自动排版」清掉位置`
      : warn
        ? `已自定义 ${used}/${OVERLAY_LIMIT}`
        : null,
  };
}

/**
 * 还能不能再改一个**没改过**的节点。
 *
 * 已经在表里的 id 永远放行——那是覆盖不是新增，条数不会涨。少了这一条判断，
 * 用户到了 200 就连自己刚改过的那个标题都不能再动一次。
 */
export function canAddOverlay(
  counts: OverlayCounts,
  kind: "nodes" | "positions",
  alreadyPresent: boolean,
): boolean {
  if (alreadyPresent) return true;
  return counts[kind] < OVERLAY_LIMIT;
}

/** PATCH 请求体里的那两张表。取快照时顺手剔除已经不存在的节点 id。 */
export interface MindmapSnapshot {
  nodes: Record<string, OverlayNode>;
  positions: Record<string, OverlayPosition>;
}

export function overlaySnapshot(
  overrides: ReadonlyMap<string, OverlayNode>,
  positions: ReadonlyMap<string, OverlayPosition>,
  nodes: MindmapTreeNode[],
): MindmapSnapshot {
  const known = new Set(nodes.map((node) => node.id));
  const snapshot: MindmapSnapshot = { nodes: {}, positions: {} };
  for (const [id, value] of overrides) {
    if (!known.has(id)) continue;
    snapshot.nodes[id] = { label: value.label.slice(0, TITLE_MAX), text: value.text.slice(0, TEXT_MAX) };
  }
  for (const [id, value] of positions) {
    if (!known.has(id)) continue;
    snapshot.positions[id] = { dx: value.dx, dy: value.dy };
  }
  return snapshot;
}

export function snapshotCounts(snapshot: MindmapSnapshot): OverlayCounts {
  return {
    nodes: Object.keys(snapshot.nodes).length,
    positions: Object.keys(snapshot.positions).length,
  };
}

/* ── 3. 串行保存队列 ───────────────────────────────────────────────────── */

export type SaveOutcome =
  /** 200。 */
  | "ok"
  /** 409：笔记变了 / 导图在别处被改过。本地这一份已经作废。 */
  | "conflict"
  /** 422（超上限、id 不合法）或网络错误：本地内容还在，可以重来。 */
  | "error";

export interface SaveQueue {
  /** 正在飞的那一份，null = 空闲。 */
  inFlight: MindmapSnapshot | null;
  /** 排在后面、已合并成一份的待发快照。 */
  pending: MindmapSnapshot | null;
  /** 上一次撞了 409：本地未保存的修改已作废，必须刷新后重来。 */
  needsRefresh: boolean;
  /** 上一次失败但内容还在，可以重试。 */
  failed: boolean;
}

export const IDLE_QUEUE: SaveQueue = {
  inFlight: null,
  pending: null,
  needsRefresh: false,
  failed: false,
};

export interface QueueStep {
  queue: SaveQueue;
  /** 现在应该发出去的那一份；null = 什么都不发。 */
  send: MindmapSnapshot | null;
}

/**
 * 入队一次保存。
 *
 * 快照是**全量**的（整份覆盖层），所以「合并」就是后来者覆盖：等待中的那一份
 * 直接被换掉，不需要逐字段 diff。这也是为什么三次快拖只会产生两条 PATCH——
 * 第二、三次都落在同一个 pending 槽里。
 */
export function queueSave(queue: SaveQueue, snapshot: MindmapSnapshot): QueueStep {
  if (queue.inFlight) {
    return { queue: { ...queue, pending: snapshot, failed: false }, send: null };
  }
  return {
    queue: { inFlight: snapshot, pending: null, needsRefresh: false, failed: false },
    send: snapshot,
  };
}

/**
 * 一次 PATCH 落定。
 *
 * 409 时**清空整个队列**：待发的那一份是基于同一个已经过期的 revision 算出来的，
 * 发出去只会再吃一个 409。此时本地未保存的修改确实丢了，界面必须明说，
 * 而不是留一条永远发不出去的队列假装还在存。
 */
export function queueSettle(queue: SaveQueue, outcome: SaveOutcome): QueueStep {
  if (outcome === "conflict") {
    return { queue: { ...IDLE_QUEUE, needsRefresh: true }, send: null };
  }
  if (outcome === "error") {
    return { queue: { ...IDLE_QUEUE, failed: true }, send: null };
  }
  const next = queue.pending;
  if (!next) return { queue: IDLE_QUEUE, send: null };
  return {
    queue: { inFlight: next, pending: null, needsRefresh: false, failed: false },
    send: next,
  };
}

/** 队列此刻是不是还有东西没落地（面板头显示「保存中…」用）。 */
export function queueBusy(queue: SaveQueue): boolean {
  return Boolean(queue.inFlight || queue.pending);
}

/* ── 4. 编辑值的清洗 ───────────────────────────────────────────────────── */

export interface EditDraft {
  label: string;
  text: string;
}

export interface EditOutcome {
  value: EditDraft;
  /** 有内容被截断，界面要说一句（服务端会直接 422，不能等它报错）。 */
  truncated: boolean;
  /** 标题空了：服务端 `min_length=1`，这次不许提交。 */
  empty: boolean;
}

/** 归一化：不间断空格换成普通空格、连续空行压到一个、去首尾。 */
export function normalizeEditValue(value: string): string {
  return String(value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function prepareEdit(draft: EditDraft): EditOutcome {
  const label = normalizeEditValue(draft.label).replace(/\s+/g, " ");
  const text = normalizeEditValue(draft.text);
  return {
    value: { label: label.slice(0, TITLE_MAX), text: text.slice(0, TEXT_MAX) },
    truncated: label.length > TITLE_MAX || text.length > TEXT_MAX,
    empty: !label,
  };
}

/** 这次编辑相对于当前节点有没有真的改动。没改就不写覆盖层、不发 PATCH。 */
export function editChanged(node: MindmapTreeNode, value: EditDraft): boolean {
  return value.label !== node.label || value.text !== (node.text || "");
}
