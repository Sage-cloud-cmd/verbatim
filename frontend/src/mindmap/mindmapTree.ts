/**
 * 思维导图的**构树**。纯函数、无 React、无 DOM，node --test 可以直接加载。
 *
 * ── 树不是后端给的 ──────────────────────────────────────────────────────
 * 服务端从不返回节点数组。`task.mindmap` 只是一层**覆盖层**（用户改过的标题/
 * 正文、拖出来的偏移），按节点 id 索引。真正的树是前端现场从 `task.summary_md`
 * 里解析出来的：`## 主干` → trunk、`### 分支` → branch、列表项/表格行 → point。
 * 因此 **id 方案必须与旧实现逐字相同**（root / t{n} / b{n} / p{n}）——服务端
 * 存的覆盖层就是按这套 id 存的，改一个前缀，用户此前的全部编辑与位置立刻对不上。
 *
 * ── 为什么用笔记而不是 chapters ─────────────────────────────────────────
 * 旧旧版拿 chapters + segments 当节点：chapters 是每 3 分钟等分切一刀、标题取
 * 那一秒的转录原句，叶子是 segment 原文截断，而「观点/证据/例子/结论」是靠
 * 正则匹配关键词编出来的（「大家好」被判成观点）。内容本身没信息量，再怎么调
 * 布局都不会好用。AI 笔记里本来就有一棵真树，用它。
 *
 * ── `local_fallback` 刻意跳过笔记 ───────────────────────────────────────
 * `summary_mode === "local_fallback"` 时那份 summary_md 是 AI 不可用时服务端
 * 生成的**机械稿**（把转录按固定规则切一切），拿它构树只会把低质量输入放大成
 * 一屏节点。这是产品决定，不是遗漏，`tests/test_detail_ui_contract.py` 钉着它。
 */

import { stripGeneratedArtifacts } from "../chat/markdownArtifacts.ts";

/* ── 形状 ──────────────────────────────────────────────────────────────── */

export interface MindmapSegmentFact {
  start?: number | null | undefined;
  end?: number | null | undefined;
  text?: string | null | undefined;
}

export interface MindmapChapterFact {
  title?: string | null | undefined;
  start?: number | null | undefined;
  end?: number | null | undefined;
  summary?: string | null | undefined;
}

/**
 * 构树只需要任务的这五个字段。刻意不收 `TaskDetail` 全量：参数越窄单测越好写，
 * 将来加字段也不会顺手把它掺进判据里（与 notesState.ts 同一条纪律）。
 */
export interface MindmapTaskFacts {
  title?: string | null | undefined;
  summary_md?: string | null | undefined;
  /** 服务端 `classify_notes_summary`：none / local_fallback / ai_or_edited。 */
  summary_mode?: string | null | undefined;
  segments?: MindmapSegmentFact[] | null | undefined;
  chapters?: MindmapChapterFact[] | null | undefined;
}

export type MindmapNodeType = "root" | "trunk" | "branch" | "point";

export interface MindmapTreeNode {
  /** `root` / `t{n}` / `b{n}` / `p{n}`。服务端覆盖层按它索引，不许改方案。 */
  id: string;
  parent: string | null;
  type: MindmapNodeType;
  /** 角标文案（主线/主干/分支/章节/要点/框架/避坑/建议/步骤/维度/对比）。 */
  kind: string;
  label: string;
  text: string;
  /** 秒。构树最后一步保证它一定是数字（见「两步回填」）。 */
  time: number;
  /** 对应转录片段下标，跳转时直接同步高亮。 */
  segmentIndex: number;
  childCount: number;
  /** AI 生成的原始文案。「恢复原文」用它，覆盖层不动这两个字段。 */
  originalLabel: string;
  originalText: string;
}

export type MindmapSource = "notes" | "chapters";

export interface MindmapTree {
  nodes: MindmapTreeNode[];
  source: MindmapSource;
}

/** 覆盖层里的一条节点改写（与 api/detail.ts 的 MindmapNode 同形）。 */
export interface OverlayNode {
  label: string;
  text: string;
}

export interface OverlayPosition {
  dx: number;
  dy: number;
}

export interface OverlayState {
  source_signature?: unknown;
  nodes?: Record<string, unknown> | undefined;
  positions?: Record<string, unknown> | undefined;
  [key: string]: unknown;
}

/* ── 文本清洗 ──────────────────────────────────────────────────────────── */

/** 标题最长 22 字（旧实现同值）。 */
export const SHORT_TITLE_MAX = 22;
/** 章节降级树最多铺 10 个，多了抽稀。 */
export const CHAPTER_LIMIT = 10;

function stripMd(text: string): string {
  return String(text)
    .replace(/^#+\s*/, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/__/g, "")
    .replace(/`/g, "")
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function dropPrefix(text: string): string {
  return text.replace(/^(主干|分支|要点|小节)\s*[:：]\s*/, "").trim();
}

/**
 * 笔记里的 `[mm:ss]` / `[hh:mm:ss]`。方括号可省（AI 有时写成 `（12:30）`），
 * 所以判据是「两到三段冒号分隔的数字」而不是方括号本身。
 */
export function timeOf(text: string): number | null {
  const match = /\[?(\d{1,2}):(\d{2})(?::(\d{2}))?\]?/.exec(String(text));
  if (!match) return null;
  const first = Number(match[1] ?? 0);
  const second = Number(match[2] ?? 0);
  if (match[3] !== undefined) return first * 3600 + second * 60 + Number(match[3]);
  return first * 60 + second;
}

function dropTime(text: string): string {
  return String(text)
    .replace(/[[（(]?\s*\d{1,2}:\d{2}(?::\d{2})?\s*[\]）)]?/g, "")
    .replace(/[，,。;；]\s*$/, "")
    .trim();
}

function clean(text: string): string {
  return dropTime(stripMd(text));
}

function shortTitle(text: string): string {
  const value = clean(text);
  const split = (value.split(/[：:。；;，,]/)[0] ?? "").trim();
  const base = split || value;
  return base.slice(0, SHORT_TITLE_MAX) + (split.length > SHORT_TITLE_MAX ? "…" : "");
}

/**
 * 角标。**只看字面**，不猜语义强度。
 *
 * 旧旧版那套 `logicKind`（观点/证据/例子/结论）是拿正则去判断一句话的论证角色，
 * 「数据要实时同步吗？」因为含「数据」被判成证据。这里退回到只认标题里真的写
 * 出来的结构词，认不出就是最中性的「要点」——认错角标比没有角标伤害大。
 */
export function inferKind(label: string, text: string = ""): string {
  const value = `${label} ${text}`;
  if (/Grilling|Brainstorming|Explore|框架/.test(value)) return "框架";
  if (/避坑|不要|避免|误区|风险/.test(value)) return "避坑";
  if (/建议|推荐|选择|选型|组合|结论/.test(value)) return "建议";
  if (/步骤|第一步|第二步|第三步|流程/.test(value)) return "步骤";
  if (/维度|能力|支持|成本|规范|原则|输出/.test(value)) return "维度";
  return "要点";
}

/* ── 笔记树 ────────────────────────────────────────────────────────────── */

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isRule(line: string): boolean {
  return /^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(line);
}

/**
 * 从 `summary_md` 构树。笔记为空、或结构太薄（不足 3 个节点）时返回 null，
 * 由 `buildMindmapTree` 决定降级。
 */
export function notesTree(task: MindmapTaskFacts): MindmapTreeNode[] | null {
  const md = stripGeneratedArtifacts(String(task.summary_md ?? ""));
  if (!md.trim()) return null;
  const segments = task.segments ?? [];

  const nearestIndex = (time: number): number => {
    let found = 0;
    for (let i = 0; i < segments.length; i += 1) {
      if (Number(segments[i]?.start ?? 0) <= time) found = i;
      else break;
    }
    return found;
  };

  type Draft = Omit<MindmapTreeNode, "childCount" | "originalLabel" | "originalText" | "time"> & {
    time: number | null;
  };

  const nodes: Draft[] = [
    {
      id: "root",
      parent: null,
      type: "root",
      kind: "主线",
      label: task.title || "整条视频",
      text: "",
      time: 0,
      segmentIndex: 0,
    },
  ];

  const summary: string[] = [];
  let summaryMode = false;
  let trunk: Draft | null = null;
  let branch: Draft | null = null;
  let ti = 0;
  let bi = 0;
  let pi = 0;

  const lines = md.split(/\r?\n/);
  const appendText = (host: Draft | null, raw: string): void => {
    if (!host || !raw) return;
    host.time ??= timeOf(raw);
    const value = clean(raw);
    if (value) host.text = host.text ? `${host.text}\n${value}` : value;
  };

  const pointFrom = (
    raw: string,
    host: Draft | null,
    forcedLabel: string | null = null,
    forcedKind: string | null = null,
  ): Draft | null => {
    if (!host) return null;
    const rawValue = String(raw).trim();
    const time = timeOf(rawValue);
    let label = forcedLabel;
    let body = rawValue;
    const bold = /^\*\*([^*]+)\*\*\s*[:：]?\s*(.*)$/.exec(rawValue);
    if (!label && bold) {
      label = clean(bold[1] ?? "");
      body = bold[2] || (bold[1] ?? "");
    }
    if (!label) {
      const colon = /^([^：:]{2,22})[：:]\s*(.+)$/.exec(stripMd(rawValue));
      if (colon) {
        label = clean(colon[1] ?? "");
        body = colon[2] ?? "";
      }
    }
    const text = clean(body);
    const safeLabel = label || shortTitle(text);
    if (!safeLabel && !text) return null;
    const node: Draft = {
      id: `p${pi}`,
      parent: host.id,
      type: "point",
      kind: forcedKind || inferKind(safeLabel, text),
      label: safeLabel || "要点",
      text: text || safeLabel,
      time,
      segmentIndex: 0,
    };
    pi += 1;
    nodes.push(node);
    return node;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    if (isRule(line)) {
      // Spaced rules formerly became list points. Reserve their old slot so saved
      // edits on following real points keep targeting the same id.
      if ((branch ?? trunk) && /^[-*]\s+/.test(line)) pi += 1;
      continue;
    }

    // `#` / `##` 是主干。`# 内容总结` 一类的整体概述写进根节点，不另开一支。
    if (/^#{1,2}\s+/.test(line) && !/^#{3,}/.test(line)) {
      const label = dropPrefix(clean(line));
      if (/^(内容总结|总结|概述|概要|摘要|总览|简介)$/.test(label)) {
        summaryMode = true;
        trunk = null;
        branch = null;
        continue;
      }
      summaryMode = false;
      trunk = {
        id: `t${ti}`,
        parent: "root",
        type: "trunk",
        kind: "主干",
        label,
        text: "",
        time: timeOf(line),
        segmentIndex: 0,
      };
      ti += 1;
      nodes.push(trunk);
      branch = null;
      continue;
    }

    if (/^#{3,}\s+/.test(line)) {
      summaryMode = false;
      if (!trunk) continue;
      const label = dropPrefix(clean(line));
      branch = {
        id: `b${bi}`,
        parent: trunk.id,
        type: "branch",
        kind: "分支",
        label,
        text: "",
        time: timeOf(line),
        segmentIndex: 0,
      };
      bi += 1;
      nodes.push(branch);
      continue;
    }

    // Markdown 对比表不能被略过：三份模板里有两份直接点名要表格。
    // 每一行变成一个完整对比节点，表头 + 单元格拼成「列名：值；列名：值」。
    if (/^\|.*\|$/.test(line) && /^\|?\s*:?-{3,}/.test((lines[i + 1] ?? "").trim())) {
      const host = branch ?? trunk;
      const headers = tableCells(line);
      i += 2;
      for (; i < lines.length && /^\|.*\|$/.test((lines[i] ?? "").trim()); i += 1) {
        const row = lines[i] ?? "";
        const cells = tableCells(row);
        const label = clean(cells[0] ?? "");
        const detail = cells
          .slice(1)
          .map((cell, index) => `${clean(headers[index + 1] ?? `方案 ${index + 1}`)}：${clean(cell)}`)
          .filter((part) => !part.endsWith("："))
          .join("；");
        const node = pointFrom(row, host, label, "对比");
        if (node) node.text = detail || label;
      }
      i -= 1;
      continue;
    }

    if (/^([-*+]|\d+[.)])\s+/.test(line)) {
      summaryMode = false;
      pointFrom(line.replace(/^([-*+]|\d+[.)])\s+/, ""), branch ?? trunk);
      continue;
    }

    // 普通正文同样是知识，不像旧旧版那样静默丢弃：章节简介写进章节卡，
    // 「内容总结」段落写进根节点。
    const paragraph = [line];
    while (i + 1 < lines.length) {
      const next = (lines[i + 1] ?? "").trim();
      if (!next) {
        i += 1;
        break;
      }
      if (isRule(next) || /^#{1,}|^([-*+]|\d+[.)])\s+|^\|.*\|$/.test(next)) break;
      paragraph.push(next);
      i += 1;
    }
    const raw = paragraph.join(" ");
    if (summaryMode) summary.push(clean(raw));
    else appendText(branch ?? trunk, raw);
  }

  const root = nodes[0];
  if (root) root.text = summary.filter(Boolean).join("\n") || task.title || "整条视频";
  if (nodes.length < 3) return null;

  /* 标题、正文里的明确时间优先。缺失时两步回填：
     ① 自下而上取子孙里最早的时间。**必须 null-safe**——早先版本没时间就返回 0，
        会把父节点的 min 一起污染成 00:00，点主干就跳回片头。
     ② 仍然为空的（底下是表格/纯文字，没有带时间戳的列表项）按文档顺序向前填，
        用它上面最近一个已知时间：笔记里的位置本来就对应视频里的位置。 */
  const kids = new Map<string, Draft[]>();
  for (const node of nodes) {
    if (!node.parent) continue;
    const list = kids.get(node.parent);
    if (list) list.push(node);
    else kids.set(node.parent, [node]);
  }
  const earliest = (node: Draft): number | null => {
    const sub = (kids.get(node.id) ?? []).map(earliest).filter((value): value is number => value != null);
    node.time ??= sub.length ? Math.min(...sub) : null;
    return node.time;
  };
  for (const node of nodes) if (node.type === "trunk") earliest(node);
  let carry = 0;
  for (const node of nodes) {
    if (node.time == null) node.time = carry;
    else carry = node.time;
  }

  return finish(
    nodes.map((node) => ({
      ...node,
      time: Number(node.time ?? 0),
      segmentIndex: nearestIndex(Number(node.time ?? 0)),
    })),
  );
}

/* ── 章节降级树 ────────────────────────────────────────────────────────── */

/** 均匀抽稀到 count 条（首尾必取）。 */
export function evenlyPick<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  const picked: T[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < count; i += 1) {
    const index = Math.round((i * (items.length - 1)) / Math.max(1, count - 1));
    if (seen.has(index)) continue;
    seen.add(index);
    const item = items[index];
    if (item !== undefined) picked.push(item);
  }
  return picked;
}

/** 连 chapters 都没有时按转录长度等分切几段，只为让降级树不至于是一个孤零零的根。 */
function fallbackChapters(segments: MindmapSegmentFact[]): MindmapChapterFact[] {
  const count = Math.min(7, Math.max(4, Math.ceil(segments.length / 7)));
  const size = Math.ceil(segments.length / count);
  const result: MindmapChapterFact[] = [];
  for (let i = 0; i < count; i += 1) {
    const slice = segments.slice(i * size, (i + 1) * size);
    if (!slice.length) continue;
    const first = slice[0];
    const last = slice[slice.length - 1];
    result.push({
      title: `第 ${i + 1} 部分`,
      start: Number(first?.start ?? 0),
      end: Number(last?.end ?? 0),
      summary: String(first?.text ?? ""),
    });
  }
  return result;
}

/**
 * 没有 AI 笔记时的降级：仍然用章节，但**只有一层**，也不再伪造
 * 「观点/证据/例子」这种编出来的标签——章节就是章节。
 */
export function chapterTree(task: MindmapTaskFacts): MindmapTreeNode[] {
  const segments = task.segments ?? [];
  if (!segments.length) return [];
  let chapters = [...(task.chapters ?? [])].sort(
    (a, b) => Number(a.start ?? 0) - Number(b.start ?? 0),
  );
  if (!chapters.length) chapters = fallbackChapters(segments);
  if (chapters.length > CHAPTER_LIMIT) chapters = evenlyPick(chapters, CHAPTER_LIMIT);

  const nodes = [
    {
      id: "root",
      parent: null,
      type: "root" as const,
      kind: "主线",
      label: task.title || "整条视频",
      text: task.title || "整条视频",
      time: 0,
      segmentIndex: 0,
    },
    ...chapters.map((chapter, index) => {
      const start = Number(chapter.start ?? 0);
      const at = segments.findIndex((segment) => Number(segment.start ?? 0) >= start);
      return {
        id: `t${index}`,
        parent: "root",
        type: "trunk" as const,
        kind: "章节",
        label: String(chapter.title || `第 ${index + 1} 段`).slice(0, 24),
        text: String(chapter.summary || chapter.title || ""),
        time: start,
        segmentIndex: at < 0 ? 0 : at,
      };
    }),
  ];
  return finish(nodes);
}

/** 补上 childCount 与「原始文案」两个派生字段。两棵树共用。 */
function finish(
  nodes: Array<Omit<MindmapTreeNode, "childCount" | "originalLabel" | "originalText">>,
): MindmapTreeNode[] {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    if (!node.parent) continue;
    counts.set(node.parent, (counts.get(node.parent) ?? 0) + 1);
  }
  return nodes.map((node) => ({
    ...node,
    childCount: counts.get(node.id) ?? 0,
    originalLabel: node.label,
    originalText: node.text,
  }));
}

/**
 * 构树入口。
 *
 * `local_fallback` 直接跳过笔记走章节树（见文件头「刻意跳过」一节）；
 * 笔记解析不出结构（节点不足 3 个）时同样降级。
 */
export function buildMindmapTree(task: MindmapTaskFacts | null | undefined): MindmapTree {
  if (!task) return { nodes: [], source: "chapters" };
  const fromNotes = task.summary_mode === "local_fallback" ? null : notesTree(task);
  if (fromNotes) return { nodes: fromNotes, source: "notes" };
  return { nodes: chapterTree(task), source: "chapters" };
}

/* ── 覆盖层 ────────────────────────────────────────────────────────────── */

export interface OverlayResult {
  /** 已经套上用户改写的树。原始文案仍留在 originalLabel / originalText。 */
  nodes: MindmapTreeNode[];
  /** 生效的标题/正文改写（未知 id 已剔除）。 */
  overrides: Map<string, OverlayNode>;
  /** 生效的位置偏移（未知 id 已剔除）。 */
  positions: Map<string, OverlayPosition>;
  /** 服务端存着一份覆盖层，但它属于**旧笔记**，本次整体丢弃。 */
  discarded: boolean;
}

function readOverlayNode(value: unknown): OverlayNode | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const label = typeof record["label"] === "string" ? record["label"] : "";
  if (!label) return null;
  return { label, text: typeof record["text"] === "string" ? record["text"] : "" };
}

function readOverlayPosition(value: unknown): OverlayPosition | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const dx = Number(record["dx"]);
  const dy = Number(record["dy"]);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return { dx, dy };
}

/**
 * 把服务端存的覆盖层套到树上。
 *
 * 判据只有一条：`mindmap.source_signature` 必须等于**当前**笔记的签名
 * （`task.mindmap_source_signature`）。不等就说明笔记在别处被改过——服务端此时
 * 已经把 mindmap 清空并 bump 了 revision，但轮询回来的那一拍里两者可能短暂并存。
 * 签名不一致时整体丢弃：拿旧笔记的改写去套新树，会把用户改过的标题贴到一个
 * 完全无关的节点上，比丢掉更糟。
 *
 * 覆盖层里指向已经不存在的 id 的条目一并忽略（笔记结构变了，节点少了几个），
 * 否则它们会一直占着 200 条的额度，用户还看不见。
 */
export function applyOverlay(
  nodes: MindmapTreeNode[],
  overlay: OverlayState | null | undefined,
  currentSignature: string | null | undefined,
): OverlayResult {
  const byId = new Set(nodes.map((node) => node.id));
  const signature = typeof overlay?.source_signature === "string" ? overlay.source_signature : "";
  const rawNodes = (overlay?.nodes ?? {}) as Record<string, unknown>;
  const rawPositions = (overlay?.positions ?? {}) as Record<string, unknown>;
  const hasAnything = Object.keys(rawNodes).length > 0 || Object.keys(rawPositions).length > 0;
  const matches = Boolean(signature) && signature === String(currentSignature ?? "");

  if (!matches) {
    return {
      nodes,
      overrides: new Map(),
      positions: new Map(),
      discarded: hasAnything,
    };
  }

  const overrides = new Map<string, OverlayNode>();
  for (const [id, value] of Object.entries(rawNodes)) {
    if (!byId.has(id)) continue;
    const node = readOverlayNode(value);
    if (node) overrides.set(id, node);
  }
  const positions = new Map<string, OverlayPosition>();
  for (const [id, value] of Object.entries(rawPositions)) {
    if (!byId.has(id)) continue;
    const position = readOverlayPosition(value);
    if (position) positions.set(id, position);
  }

  return {
    nodes: nodes.map((node) => {
      const override = overrides.get(node.id);
      if (!override) return node;
      return { ...node, label: override.label || node.label, text: override.text };
    }),
    overrides,
    positions,
    discarded: false,
  };
}

/** 折叠之后仍然可见的那些节点，按前序展开。折叠的节点本身可见，它的子树不可见。 */
export function visibleNodes(
  nodes: MindmapTreeNode[],
  collapsed: ReadonlySet<string>,
): MindmapTreeNode[] {
  if (!nodes.length) return [];
  const kids = new Map<string, MindmapTreeNode[]>();
  for (const node of nodes) {
    if (!node.parent) continue;
    const list = kids.get(node.parent);
    if (list) list.push(node);
    else kids.set(node.parent, [node]);
  }
  const out: MindmapTreeNode[] = [];
  const walk = (node: MindmapTreeNode): void => {
    out.push(node);
    if (collapsed.has(node.id)) return;
    for (const child of kids.get(node.id) ?? []) walk(child);
  };
  const root = nodes[0];
  if (root) walk(root);
  return out;
}

/** 面板头那一行「N 个节点」旁边的结构说明。 */
export function treeSummaryLabel(tree: MindmapTree): string {
  const count = (type: MindmapNodeType): number =>
    tree.nodes.filter((node) => node.type === type).length;
  if (tree.source === "notes") {
    return `${count("trunk")} 主干 · ${count("branch")} 分支 · ${count("point")} 要点`;
  }
  return `${count("trunk")} 个章节`;
}
