/**
 * 思维导图的**布局**。纯函数、无 React、无 DOM，node --test 可以直接加载。
 *
 * ── 为什么测量与布局必须分开 ────────────────────────────────────────────
 * 卡片是 HTML（要自动换行、要能就地编辑、要有真的命中区），高度只有浏览器
 * 知道。旧实现把「建 DOM → 读 offsetHeight → 算坐标 → 写 transform」揉成一个
 * 340 行的 `paintMindmap`，于是布局这件事既没法单测，也没法在不重建 DOM 的
 * 情况下重算（换个密度就要把整棵树的 DOM 全部重建一遍）。
 *
 * 这里的分工是：调用方负责**量**（ResizeObserver），本模块负责**算**。
 * 输入是「可见节点 + 每个节点的尺寸 + 折叠集合 + 位置偏移 + 密度」，
 * 输出是每个节点的世界坐标、连线端点和世界边界。同一份输入永远得到同一份输出。
 *
 * ── 双向树 ──────────────────────────────────────────────────────────────
 * 根的子节点对半分到左右两侧（前一半向左、后一半向右），于是一张 40 个节点的
 * 图在 16:9 的面板里不会长成一条向右无限延伸的横带。列距、间距沿用旧实现的
 * 数值：第一列离根 360，之后每层 330；同层兄弟间距完整密度 18、只看标题 12。
 */
import type { MindmapTreeNode } from "./mindmapTree";

/** 第一列（根的直接子节点）中心离根中心的水平距离。 */
export const FIRST_COLUMN = 360;
/** 之后每加一层的列距。 */
export const COLUMN_GAP = 330;
/** 同层兄弟的垂直间距：完整 / 只看标题。 */
export const ROW_GAP_FULL = 18;
export const ROW_GAP_TITLES = 12;
/** 世界边界四周的留白，保证拖到最边上的卡片也不贴边。 */
export const WORLD_PADDING = 64;
/** 还没量到尺寸时的兜底，只影响第一帧（下一帧 ResizeObserver 就把真值送来了）。 */
export const FALLBACK_SIZE = { width: 240, height: 96 } as const;

export type MindmapDensity = "full" | "titles";

export interface Measure {
  width: number;
  height: number;
}

export interface LayoutOffset {
  dx: number;
  dy: number;
}

export interface LayoutInput {
  /** **可见**节点，前序排列，第一个必须是根（见 mindmapTree.visibleNodes）。 */
  nodes: MindmapTreeNode[];
  measures: ReadonlyMap<string, Measure>;
  collapsed: ReadonlySet<string>;
  positions: ReadonlyMap<string, LayoutOffset>;
  density: MindmapDensity;
}

export interface NodeLayout {
  id: string;
  /** 世界坐标左上角（已叠加用户偏移）。 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** -1 左、0 根、1 右。连线要靠它决定从卡片哪一边出发。 */
  side: -1 | 0 | 1;
  depth: number;
  /** 自动排版给出的位置（未叠加偏移）。「自动排版」按钮把 x/y 还原成它。 */
  baseX: number;
  baseY: number;
}

export interface EdgeLayout {
  /** 子节点 id，同时也是这条边的 key。 */
  id: string;
  parent: string;
  /** 三次贝塞尔的 `d`，直接给 <path>。 */
  d: string;
}

export interface LayoutResult {
  nodes: NodeLayout[];
  byId: Map<string, NodeLayout>;
  edges: EdgeLayout[];
  /** 世界尺寸，SVG 的 viewBox 与「适合画布」都用它。 */
  width: number;
  height: number;
}

const EMPTY: LayoutResult = { nodes: [], byId: new Map(), edges: [], width: 0, height: 0 };

function measureOf(measures: ReadonlyMap<string, Measure>, id: string): Measure {
  const value = measures.get(id);
  if (!value || !(value.width > 0) || !(value.height > 0)) return FALLBACK_SIZE;
  return value;
}

/**
 * 算出每个可见节点的世界坐标。
 *
 * 折叠的节点其子树**不参与高度**——这正是折叠要解决的问题（旧实现做对了这一点，
 * 保留）：`nodes` 里已经没有被折叠掉的子孙，`subtreeHeight` 于是自然只算可见的那些。
 */
export function layoutMindmap(input: LayoutInput): LayoutResult {
  const { nodes, measures, collapsed, positions, density } = input;
  const root = nodes[0];
  if (!root) return EMPTY;

  const visible = new Set(nodes.map((node) => node.id));
  const kids = new Map<string, MindmapTreeNode[]>();
  for (const node of nodes) {
    if (!node.parent || !visible.has(node.parent)) continue;
    // 折叠的节点在这一层就被切断，它的子孙不进任何人的 kids。
    if (collapsed.has(node.parent)) continue;
    const list = kids.get(node.parent);
    if (list) list.push(node);
    else kids.set(node.parent, [node]);
  }

  const gap = density === "full" ? ROW_GAP_FULL : ROW_GAP_TITLES;
  const heightMemo = new Map<string, number>();
  const subtreeHeight = (node: MindmapTreeNode): number => {
    const memo = heightMemo.get(node.id);
    if (memo !== undefined) return memo;
    const own = measureOf(measures, node.id).height;
    const children = kids.get(node.id) ?? [];
    const total = children.length
      ? children.reduce((sum, child) => sum + subtreeHeight(child), 0) + gap * (children.length - 1)
      : 0;
    const value = Math.max(own, total);
    heightMemo.set(node.id, value);
    return value;
  };
  const groupHeight = (group: MindmapTreeNode[]): number =>
    group.length
      ? group.reduce((sum, node) => sum + subtreeHeight(node), 0) + gap * (group.length - 1)
      : 0;

  const rootKids = kids.get(root.id) ?? [];
  const leftCount = Math.floor(rootKids.length / 2);
  const leftRoots = rootKids.slice(0, leftCount);
  const rightRoots = rootKids.slice(leftCount);
  const leftHeight = groupHeight(leftRoots);
  const rightHeight = groupHeight(rightRoots);
  const rootMeasure = measureOf(measures, root.id);
  const contentHeight = Math.max(rootMeasure.height, leftHeight, rightHeight, 360);

  const layouts = new Map<string, NodeLayout>();
  const place = (node: MindmapTreeNode, depth: number, side: -1 | 1, top: number): void => {
    const measure = measureOf(measures, node.id);
    const area = subtreeHeight(node);
    const centerX = side * (FIRST_COLUMN + (depth - 1) * COLUMN_GAP);
    layouts.set(node.id, {
      id: node.id,
      x: centerX - measure.width / 2,
      y: top + (area - measure.height) / 2,
      width: measure.width,
      height: measure.height,
      side,
      depth,
      baseX: 0,
      baseY: 0,
    });
    const children = kids.get(node.id) ?? [];
    if (!children.length) return;
    let cursor = top + (area - groupHeight(children)) / 2;
    for (const child of children) {
      place(child, depth + 1, side, cursor);
      cursor += subtreeHeight(child) + gap;
    }
  };

  layouts.set(root.id, {
    id: root.id,
    x: -rootMeasure.width / 2,
    y: (contentHeight - rootMeasure.height) / 2,
    width: rootMeasure.width,
    height: rootMeasure.height,
    side: 0,
    depth: 0,
    baseX: 0,
    baseY: 0,
  });

  let cursor = (contentHeight - leftHeight) / 2;
  for (const node of leftRoots) {
    place(node, 1, -1, cursor);
    cursor += subtreeHeight(node) + gap;
  }
  cursor = (contentHeight - rightHeight) / 2;
  for (const node of rightRoots) {
    place(node, 1, 1, cursor);
    cursor += subtreeHeight(node) + gap;
  }

  // 自动位置先记成 base，再叠加用户拖出来的偏移。两者分开保存，
  // 「自动排版」只要把 positions 清空即可，不必重算一遍布局。
  const values = [...layouts.values()];
  for (const layout of values) {
    layout.baseX = layout.x;
    layout.baseY = layout.y;
    const offset = positions.get(layout.id);
    if (!offset) continue;
    layout.x += Number(offset.dx) || 0;
    layout.y += Number(offset.dy) || 0;
  }

  // 把整个世界平移到第一象限，SVG 的 viewBox 才能从 0,0 起算。
  const minX = Math.min(...values.map((item) => item.x));
  const minY = Math.min(...values.map((item) => item.y));
  const maxX = Math.max(...values.map((item) => item.x + item.width));
  const maxY = Math.max(...values.map((item) => item.y + item.height));
  const shiftX = WORLD_PADDING - minX;
  const shiftY = WORLD_PADDING - minY;
  for (const layout of values) {
    layout.x += shiftX;
    layout.y += shiftY;
    layout.baseX += shiftX;
    layout.baseY += shiftY;
  }

  const width = Math.max(1, Math.ceil(maxX - minX + WORLD_PADDING * 2));
  const height = Math.max(1, Math.ceil(maxY - minY + WORLD_PADDING * 2));

  return {
    nodes: nodes.map((node) => layouts.get(node.id)).filter((item): item is NodeLayout => !!item),
    byId: layouts,
    edges: buildEdges(nodes, layouts),
    width,
    height,
  };
}

/**
 * 连线。三次贝塞尔，控制点取两端中点的水平位置——同一层的兄弟因此会有一束
 * 平行的曲线，而不是一把交叉的直线。
 */
export function buildEdges(
  nodes: MindmapTreeNode[],
  layouts: ReadonlyMap<string, NodeLayout>,
): EdgeLayout[] {
  const edges: EdgeLayout[] = [];
  for (const node of nodes) {
    if (!node.parent) continue;
    const child = layouts.get(node.id);
    const parent = layouts.get(node.parent);
    if (!child || !parent) continue;
    edges.push({ id: node.id, parent: node.parent, d: edgePath(parent, child) });
  }
  return edges;
}

/**
 * 一条边的 `d`。单独导出是因为**拖动过程中**要在不重算整份布局的情况下
 * 只更新受影响的那几条：一次 pointermove 重排 300 个节点的话，60fps 是保不住的。
 */
export function edgePath(parent: NodeLayout, child: NodeLayout): string {
  // 根在中间，两侧的孩子各从根的对应一边出发。
  const side = child.side === 0 ? 1 : child.side;
  const sx = parent.x + (side > 0 ? parent.width : 0);
  const sy = parent.y + parent.height / 2;
  const tx = child.x + (side > 0 ? 0 : child.width);
  const ty = child.y + child.height / 2;
  const middle = (sx + tx) / 2;
  return `M ${round(sx)} ${round(sy)} C ${round(middle)} ${round(sy)}, ${round(middle)} ${round(ty)}, ${round(tx)} ${round(ty)}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 缩放上下限，沿用旧实现（0.14 能看下 300 个节点，1.8 够看清正文）。 */
export const MIN_SCALE = 0.14;
export const MAX_SCALE = 1.8;

export function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, value));
}

export interface Viewport {
  scale: number;
  x: number;
  y: number;
}

/** 「适合画布」：把整个世界缩到刚好放进视口并居中。不放大（上限 1）。 */
export function fitViewport(
  world: { width: number; height: number },
  host: { width: number; height: number },
): Viewport {
  if (!world.width || !world.height || !host.width || !host.height) {
    return { scale: 1, x: 0, y: 0 };
  }
  // Overview must fit even a very tall tree; the manual zoom floor would clip it.
  const scale = Math.min(1, Math.max(1, host.width - 28) / world.width, Math.max(1, host.height - 28) / world.height);
  return {
    scale,
    x: (host.width - world.width * scale) / 2,
    y: (host.height - world.height * scale) / 2,
  };
}

/**
 * 打开面板时的**第一眼**。
 *
 * 不能直接用「适合画布」：一棵 50 个节点、四层深的树在 700px 宽的右栏里
 * 缩到 17% 才放得下，那一屏上没有一个字能读——用户拿到的是一张缩略图，
 * 还得先自己放大一遍。所以第一眼有一个可读下限：
 *
 *   · 首屏仅用根与第一层的范围估算比例；
 *   · 放不下 → 退到85%可读下限，把**根节点**摆到视口中间。根是这棵树的入口，
 *     从它开始往外看，比从某个角落开始有意义。
 *
 * 「适合画布」按钮仍然给的是真正的全图，两者各司其职。
 */
export const READABLE_MIN_SCALE = 0.85;

export function initialViewport(
  world: { width: number; height: number },
  host: { width: number; height: number },
  root: { x: number; y: number; width: number; height: number } | undefined,
  minimumScale = READABLE_MIN_SCALE,
): Viewport {
  const fitted = fitViewport(world, host);
  if (!root) return fitted;
  const scale = Math.max(minimumScale, fitted.scale);
  return {
    scale,
    x: host.width / 2 - (root.x + root.width / 2) * scale,
    y: host.height / 2 - (root.y + root.height / 2) * scale,
  };
}

/**
 * 焦点缩放：缩放前后，`focal`（视口坐标）指向的那个世界点保持不动。
 * 滚轮与双指 pinch 共用这一个函数——两者的差别只在 factor 和 focal 从哪来。
 */
export function zoomAt(
  viewport: Viewport,
  factor: number,
  focal: { x: number; y: number },
  minimumScale = MIN_SCALE,
): Viewport {
  // A fitted overview can start below the manual floor. Zoom from that actual
  // scale instead of jumping abruptly to MIN_SCALE on the first gesture.
  const floor = Math.min(minimumScale, viewport.scale);
  const target = viewport.scale * factor;
  const next = Number.isFinite(target) ? Math.max(floor, Math.min(MAX_SCALE, target)) : viewport.scale;
  const worldX = (focal.x - viewport.x) / viewport.scale;
  const worldY = (focal.y - viewport.y) / viewport.scale;
  return { scale: next, x: focal.x - worldX * next, y: focal.y - worldY * next };
}
