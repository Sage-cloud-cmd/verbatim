/**
 * 钉住思维导图的布局。
 *
 * 布局之所以要是纯函数：卡片高度只有浏览器知道（要自动换行、要能就地编辑），
 * 但**怎么摆**不该因此变成一段只能靠肉眼验的 DOM 操作。旧实现把「建 DOM →
 * 读 offsetHeight → 算坐标 → 写 transform」揉成一个 340 行的函数，于是
 * 「折叠之后子树还占不占高」这种问题只能靠截图对比。
 *
 * 这里量与算分开：本文件喂进去的是假尺寸，验的是坐标。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clampScale,
  COLUMN_GAP,
  fitViewport,
  FIRST_COLUMN,
  initialViewport,
  layoutMindmap,
  MAX_SCALE,
  MIN_SCALE,
  READABLE_MIN_SCALE,
  ROW_GAP_FULL,
  WORLD_PADDING,
  zoomAt,
  type Measure,
} from "../src/mindmap/mindmapLayout.ts";
import { visibleNodes, type MindmapTreeNode } from "../src/mindmap/mindmapTree.ts";

const SIZE: Measure = { width: 200, height: 100 };

function node(
  id: string,
  parent: string | null,
  type: MindmapTreeNode["type"],
  childCount = 0,
): MindmapTreeNode {
  return {
    id,
    parent,
    type,
    kind: "要点",
    label: id,
    text: "",
    time: 0,
    segmentIndex: 0,
    childCount,
    originalLabel: id,
    originalText: "",
  };
}

function measures(ids: string[]): Map<string, Measure> {
  return new Map(ids.map((id) => [id, SIZE]));
}

function run(
  nodes: MindmapTreeNode[],
  options: {
    collapsed?: Set<string>;
    positions?: Map<string, { dx: number; dy: number }>;
    density?: "full" | "titles";
  } = {},
) {
  const collapsed = options.collapsed ?? new Set<string>();
  const visible = visibleNodes(nodes, collapsed);
  return layoutMindmap({
    nodes: visible,
    measures: measures(nodes.map((item) => item.id)),
    collapsed,
    positions: options.positions ?? new Map(),
    density: options.density ?? "full",
  });
}

/* ── 基本 ──────────────────────────────────────────────────────────────── */

test("空树：什么都不画，宽高都是 0", () => {
  const result = layoutMindmap({
    nodes: [],
    measures: new Map(),
    collapsed: new Set(),
    positions: new Map(),
    density: "full",
  });
  assert.deepEqual(result.nodes, []);
  assert.deepEqual(result.edges, []);
  assert.equal(result.width, 0);
  assert.equal(result.height, 0);
});

test("只有一个根：世界就是这张卡加四周留白", () => {
  const result = run([node("root", null, "root")]);
  assert.equal(result.nodes.length, 1);
  assert.equal(result.width, SIZE.width + WORLD_PADDING * 2);
  assert.equal(result.height, SIZE.height + WORLD_PADDING * 2);
  const root = result.byId.get("root");
  assert.equal(root?.x, WORLD_PADDING);
  assert.equal(root?.side, 0);
  assert.equal(root?.depth, 0);
});

test("根的子节点对半分左右：前一半向左，后一半向右", () => {
  const nodes = [
    node("root", null, "root", 4),
    node("t0", "root", "trunk"),
    node("t1", "root", "trunk"),
    node("t2", "root", "trunk"),
    node("t3", "root", "trunk"),
  ];
  const result = run(nodes);
  assert.deepEqual(
    ["t0", "t1", "t2", "t3"].map((id) => result.byId.get(id)?.side),
    [-1, -1, 1, 1],
  );
  const root = result.byId.get("root");
  const left = result.byId.get("t0");
  const right = result.byId.get("t2");
  assert.ok(root && left && right);
  // 左侧那一列的中心在根中心左边 FIRST_COLUMN 处（卡片宽度对称扣掉）。
  assert.equal(left.x + left.width / 2, root.x + root.width / 2 - FIRST_COLUMN);
  assert.equal(right.x + right.width / 2, root.x + root.width / 2 + FIRST_COLUMN);
});

test("奇数个子节点：多出来的那一个归右侧（floor 分左）", () => {
  const nodes = [
    node("root", null, "root", 3),
    node("t0", "root", "trunk"),
    node("t1", "root", "trunk"),
    node("t2", "root", "trunk"),
  ];
  const result = run(nodes);
  assert.deepEqual(
    ["t0", "t1", "t2"].map((id) => result.byId.get(id)?.side),
    [-1, 1, 1],
  );
});

test("每深一层，列距是 COLUMN_GAP，并且不跨到另一侧去", () => {
  const nodes = [
    node("root", null, "root", 1),
    node("t0", "root", "trunk", 1),
    node("b0", "t0", "branch", 1),
    node("p0", "b0", "point"),
  ];
  const result = run(nodes);
  const root = result.byId.get("root");
  const center = (root?.x ?? 0) + (root?.width ?? 0) / 2;
  const at = (id: string) => {
    const item = result.byId.get(id);
    return (item?.x ?? 0) + (item?.width ?? 0) / 2 - center;
  };
  // 只有一个子节点时 floor(1/2)=0 → 全在右侧。
  assert.equal(at("t0"), FIRST_COLUMN);
  assert.equal(at("b0"), FIRST_COLUMN + COLUMN_GAP);
  assert.equal(at("p0"), FIRST_COLUMN + COLUMN_GAP * 2);
  assert.deepEqual(
    ["t0", "b0", "p0"].map((id) => result.byId.get(id)?.depth),
    [1, 2, 3],
  );
});

/* ── 折叠 ──────────────────────────────────────────────────────────────── */

test("折叠之后，被折起来的子树一点高度都不占", () => {
  const nodes = [
    node("root", null, "root", 2),
    node("t0", "root", "trunk", 3),
    node("p0", "t0", "point"),
    node("p1", "t0", "point"),
    node("p2", "t0", "point"),
    node("t1", "root", "trunk"),
  ];
  const open = run(nodes);
  const folded = run(nodes, { collapsed: new Set(["t0"]) });
  assert.ok(folded.height < open.height, `${folded.height} 应该小于 ${open.height}`);
  // 折叠的节点自己还在，它的孩子一个都不在。
  assert.ok(folded.byId.has("t0"));
  assert.ok(!folded.byId.has("p0"));
  // 三个兄弟展开时的总高 = 3 张卡 + 2 个间距。
  const openT0 = open.byId.get("t0");
  const openP0 = open.byId.get("p0");
  const openP2 = open.byId.get("p2");
  assert.ok(openT0 && openP0 && openP2);
  assert.equal(openP2.y - openP0.y, (SIZE.height + ROW_GAP_FULL) * 2);
  // 父节点垂直居中于自己的子树。
  assert.equal(openT0.y + openT0.height / 2, (openP0.y + openP2.y + SIZE.height) / 2);
});

test("连线：每个非根节点一条，折叠掉的那些边一并消失", () => {
  const nodes = [
    node("root", null, "root", 1),
    node("t0", "root", "trunk", 2),
    node("p0", "t0", "point"),
    node("p1", "t0", "point"),
  ];
  assert.deepEqual(
    run(nodes).edges.map((edge) => [edge.id, edge.parent]),
    [
      ["t0", "root"],
      ["p0", "t0"],
      ["p1", "t0"],
    ],
  );
  assert.deepEqual(
    run(nodes, { collapsed: new Set(["t0"]) }).edges.map((edge) => edge.id),
    ["t0"],
  );
  assert.match(String(run(nodes).edges[0]?.d), /^M [\d.-]+ [\d.-]+ C /);
});

/* ── 偏移 ──────────────────────────────────────────────────────────────── */

test("用户拖出来的偏移叠加在自动位置上，base 仍记着自动位置", () => {
  const nodes = [node("root", null, "root", 1), node("t0", "root", "trunk")];
  const plain = run(nodes);
  const moved = run(nodes, { positions: new Map([["t0", { dx: 40, dy: -25 }]]) });
  const before = plain.byId.get("t0");
  const after = moved.byId.get("t0");
  assert.ok(before && after);
  // 世界会被重新框一遍，所以比的是「相对根的位移」而不是绝对坐标。
  const rel = (result: typeof plain, id: string) => {
    const root = result.byId.get("root");
    const item = result.byId.get(id);
    return { dx: (item?.x ?? 0) - (root?.x ?? 0), dy: (item?.y ?? 0) - (root?.y ?? 0) };
  };
  const a = rel(plain, "t0");
  const b = rel(moved, "t0");
  assert.equal(b.dx - a.dx, 40);
  assert.equal(b.dy - a.dy, -25);
  // baseX/baseY 是「自动排版会把它放回哪」，清空 positions 即可回去。
  assert.equal(after.x - after.baseX, 40);
  assert.equal(after.y - after.baseY, -25);
});

test("没量到尺寸的节点用兜底尺寸，不会算出 NaN", () => {
  const result = layoutMindmap({
    nodes: [node("root", null, "root", 1), node("t0", "root", "trunk")],
    measures: new Map(),
    collapsed: new Set(),
    positions: new Map(),
    density: "full",
  });
  for (const item of result.nodes) {
    assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y), JSON.stringify(item));
    assert.ok(item.width > 0 && item.height > 0);
  }
});

test("只看标题的密度用更小的行距，整张图更矮", () => {
  const nodes = [
    node("root", null, "root", 3),
    node("t0", "root", "trunk"),
    node("t1", "root", "trunk"),
    node("t2", "root", "trunk"),
  ];
  assert.ok(run(nodes, { density: "titles" }).height <= run(nodes, { density: "full" }).height);
});

/* ── 视口 ──────────────────────────────────────────────────────────────── */

test("缩放上下限就是 0.14–1.8，越界夹住", () => {
  assert.equal(clampScale(0.01), MIN_SCALE);
  assert.equal(clampScale(99), MAX_SCALE);
  assert.equal(clampScale(Number.NaN), 1);
});

test("适合画布：整张图放得进视口并居中，且不放大", () => {
  const viewport = fitViewport({ width: 2000, height: 1000 }, { width: 800, height: 600 });
  assert.ok(viewport.scale < 1);
  assert.ok(2000 * viewport.scale <= 800);
  assert.equal(viewport.x, (800 - 2000 * viewport.scale) / 2);
  // 世界比视口小的时候不放大——放大只会让一张小图糊成马赛克。
  assert.equal(fitViewport({ width: 100, height: 100 }, { width: 800, height: 600 }).scale, 1);
  assert.equal(fitViewport({ width: 0, height: 0 }, { width: 800, height: 600 }).scale, 1);
});

test("焦点缩放：焦点指向的那个世界点缩放前后不动（滚轮与双指共用）", () => {
  const before = { scale: 1, x: 50, y: 20 };
  const focal = { x: 300, y: 200 };
  const world = { x: (focal.x - before.x) / before.scale, y: (focal.y - before.y) / before.scale };
  const after = zoomAt(before, 1.5, focal);
  assert.equal(after.scale, 1.5);
  assert.ok(Math.abs(after.x + world.x * after.scale - focal.x) < 1e-9);
  assert.ok(Math.abs(after.y + world.y * after.scale - focal.y) < 1e-9);
  // 夹到上限之后再放大不会继续跑。
  assert.equal(zoomAt({ scale: MAX_SCALE, x: 0, y: 0 }, 4, focal).scale, MAX_SCALE);
});

test("第一眼只看根与第一层，缩放不低于85%并把根摆中间", () => {
  const host = { width: 700, height: 600 };
  const root = { x: 900, y: 400, width: 240, height: 120 };

  // 小图：本来就放得下，第一眼与「适合画布」完全一致。
  const small = { width: 600, height: 400 };
  assert.deepEqual(initialViewport(small, host, root), { scale: 1, x: host.width / 2 - root.x - root.width / 2, y: host.height / 2 - root.y - root.height / 2 });

  // 大图：适合画布会缩到看不清，第一眼退到下限并把根居中。
  const big = { width: 4200, height: 2600 };
  assert.ok(fitViewport(big, host).scale < READABLE_MIN_SCALE);
  const first = initialViewport(big, host, root);
  assert.equal(first.scale, 0.85);
  assert.equal(first.x + (root.x + root.width / 2) * first.scale, host.width / 2);
  assert.equal(first.y + (root.y + root.height / 2) * first.scale, host.height / 2);

  // 没有根（空图）时退回「适合画布」，不产生 NaN。
  assert.deepEqual(initialViewport(big, host, undefined), fitViewport(big, host));
});

test('触屏按44px控件设100%最小缩放，继续缩小不会平移焦点', () => {
  assert.deepEqual(zoomAt({ scale: 1, x: 10, y: 20 }, .2, { x: 100, y: 100 }, 1), { scale: 1, x: 10, y: 20 });
});

test("大图总览不受手动缩放下限限制，所有节点所在世界都必须可见", () => {
  const world = { width: 4800, height: 12000 };
  const host = { width: 375, height: 500 };
  const camera = fitViewport(world, host);
  assert.ok(camera.scale * world.width <= host.width);
  assert.ok(camera.scale * world.height <= host.height);
  assert.ok(camera.x >= 0 && camera.y >= 0);
  const zoomed = zoomAt(camera, 1.25, { x: 100, y: 100 });
  assert.ok(Math.abs(zoomed.scale - camera.scale * 1.25) < 1e-9, "从总览放大时不能突然跳到手动下限");
});
