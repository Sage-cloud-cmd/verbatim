/**
 * ≤820px 单栏下「左右滑切换两栏」的纯判据。
 *
 * 为什么要有它：单栏下两块内容（视频与转录 / AI 工作区）只能靠顶栏那一排
 * 按钮来回切，而那排按钮在屏幕最上方——读到一半想看笔记，得先把大拇指
 * 举到顶栏。左右滑是这种「两页并排」版面的通用手势，成本是零个像素。
 *
 * 三条判据缺一不可，每一条都对着一种误触：
 *   1. 位移够大（60px）——手指在正文上轻轻一挪不算切页
 *   2. 横向明显压过纵向（1.5 倍）——竖着滚正文时手指从来不是完全垂直的
 *   3. 起点不在「自己要手势」的元素里（思维导图画布、横向滚动条）
 *      —— 这一条不在本文件里判（要问 DOM），见 Workspace.tsx
 *
 * 不 import React、不碰 window，frontend/tests/detail-swipe.test.ts 直接跑。
 */

/** 触发切页需要的横向位移（px）。 */
export const SWIPE_THRESHOLD = 60;

/** 横向要压过纵向多少倍才算「这是一次横滑」。 */
export const SWIPE_RATIO = 1.5;

export type SwipeIntent = "next" | "previous" | null;

/**
 * 这一次滑动想做什么。
 *
 * @param dx 终点减起点的横向位移（向左滑为负）
 * @param dy 纵向位移
 */
export function swipeIntent(
  dx: number,
  dy: number,
  threshold: number = SWIPE_THRESHOLD,
): SwipeIntent {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.abs(dx) < threshold) return null;
  if (Math.abs(dx) < Math.abs(dy) * SWIPE_RATIO) return null;
  // 向左滑 = 把右边那一页拉过来 = 下一栏。与所有分页手势的方向一致。
  return dx < 0 ? "next" : "previous";
}

/** 两栏的顺序。左栏（视频与转录）在前，右栏（AI 工作区）在后。 */
export const PANE_ORDER = ["transcript", "aside"] as const;
export type PaneName = (typeof PANE_ORDER)[number];

/** 按手势算出下一栏。已经在这一端就返回原值（不回绕）。 */
export function paneAfterSwipe(current: PaneName, intent: SwipeIntent): PaneName {
  if (!intent) return current;
  const at = PANE_ORDER.indexOf(current);
  const next = intent === "next" ? at + 1 : at - 1;
  return PANE_ORDER[Math.max(0, Math.min(PANE_ORDER.length - 1, next))] ?? current;
}
