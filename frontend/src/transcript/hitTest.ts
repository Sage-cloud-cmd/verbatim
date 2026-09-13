/**
 * 「点在正文上，但没点中任何一句」的兜底。
 *
 * 实测（审计 N）：在阅读区里按 6×3px 的网格取样 11220 个点，**57% 落空**——
 * 落点是段落的内边距、句子之间的行末空白、以及 `<p>` 自己。用户的体感是
 * 「有时候点一下会跳，有时候没反应」，而他并不知道自己点的是「行末那一小截」。
 *
 * 两件事一起解决：
 *   1. `.sentence` 用 padding-block 把行高里的空白吃满（CSS，不影响行盒高度）；
 *   2. 剩下的空白（行末、段落内边距）由 `<p>` 接住，交给这里换算成「最近的一句」。
 *
 * 先问浏览器的插入点命中（caretPositionFromPoint / caretRangeFromPoint）——
 * 它认得「这一行末尾的空白属于哪一段文字」；问不出来再退回矩形最近邻。
 *
 * 纯几何的那一半（pickNearestRect）不碰 DOM，frontend/tests/transcript-hit.test.ts
 * 直接跑。
 */

export interface SentenceRect {
  index: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * 在若干句子的矩形里挑离 (x, y) 最近的一句。
 *
 * 判据分两级，顺序很重要：
 *   1. **先看行**。y 落在哪一行里，答案就只能在那一行里选——点在第 3 行的
 *      行末空白上，正确答案是第 3 行最后那一句，而不是第 4 行开头那句
 *      （后者的欧氏距离常常更近，因为行高只有 28px 而行宽有 400px）。
 *   2. 同一行里比水平距离；没有任何一行命中（点在段落上下的内边距里）
 *      才退回整体的欧氏距离。
 *
 * 一句话可能有多个矩形（跨行的句子），调用方把每一个都传进来，index 重复没关系。
 */
export function pickNearestRect(rects: readonly SentenceRect[], x: number, y: number): number | null {
  if (!rects.length) return null;

  let bestInRow: SentenceRect | null = null;
  let bestInRowGap = Infinity;
  let best: SentenceRect | null = null;
  let bestGap = Infinity;

  for (const rect of rects) {
    const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    if (dy === 0) {
      if (dx < bestInRowGap) {
        bestInRowGap = dx;
        bestInRow = rect;
      }
    }
    const gap = Math.hypot(dx, dy);
    if (gap < bestGap) {
      bestGap = gap;
      best = rect;
    }
  }
  return (bestInRow ?? best)?.index ?? null;
}

/** 把一个元素里所有 `[data-seg]` 的每一个换行矩形摊平。 */
export function collectSentenceRects(root: HTMLElement): SentenceRect[] {
  const out: SentenceRect[] = [];
  for (const node of root.querySelectorAll<HTMLElement>("[data-seg]")) {
    const index = Number(node.getAttribute("data-seg"));
    if (!Number.isInteger(index)) continue;
    for (const rect of node.getClientRects()) {
      out.push({ index, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
    }
  }
  return out;
}

/**
 * 这个坐标该算作哪一句。返回 null = 这里确实不该有反应。
 *
 * @param root 段落的正文元素（`<p class=text>`）
 */
export function sentenceAtPoint(root: HTMLElement, x: number, y: number): number | null {
  // 1) 浏览器的插入点命中。行末空白、字间空隙它都认得，比我们自己算准。
  const doc = root.ownerDocument;
  type WithCaret = Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const withCaret = doc as WithCaret;
  let node: Node | null = null;
  try {
    node = withCaret.caretPositionFromPoint?.(x, y)?.offsetNode ?? null;
    if (!node) node = withCaret.caretRangeFromPoint?.(x, y)?.startContainer ?? null;
  } catch {
    node = null;
  }
  if (node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const hit = element?.closest<HTMLElement>("[data-seg]");
    // 命中必须落在**这一段**里：插入点命中在段落边界上会跑到隔壁段落去。
    if (hit && root.contains(hit)) {
      const index = Number(hit.getAttribute("data-seg"));
      if (Number.isInteger(index)) return index;
    }
  }

  // 2) 退回矩形最近邻。
  return pickNearestRect(collectSentenceRects(root), x, y);
}
