/**
 * 转录内搜索的**纯数据层**。
 *
 * 老实现（static/detail.js 的 markHits，已删除；审计 H4）是这样干的：拿 TreeWalker 走
 * 一遍 DOM，把命中的文本节点 `replaceWith` 成 `<mark>` 片段；清除时再
 * `replaceWith(textNode)` + `normalize()` 还原。在 React 里这是**不能做**的——
 * 那些文本节点由 React 管理，被就地换掉之后 React 手里的 fiber 与真实 DOM
 * 就对不上了，下一次重渲染（轮询、译文回填）不是抛错就是把标记连同正文一起
 * 洗掉。
 *
 * 所以这里把「哪里命中了」变成一次**对文本的纯计算**：
 *   · `collectHits` 从行文本数组算出全部命中，与 DOM 无关；
 *   · `splitMatches` 把一行文本切成「命中 / 非命中」片段，交给 React 渲染
 *     成 `<mark>`。
 *
 * 好处不只是安全：命中列表在**段落还没被绘制**时就已经存在。正文用了
 * `content-visibility: auto`，视野外的段落浏览器不做布局与绘制；若命中靠扫
 * DOM 得出，那些段落里的命中就要等滚到才被发现，「共 18 处」会一路变。
 *
 * 行（row）是一个抽象下标，由调用方定义：
 *   · 转录 / 字幕：row = 片段下标
 *   · 章节：row = 章节下标 × 2（标题）或 × 2 + 1（摘要）——一个章节卡有两段
 *     可搜的文字，用同一套「一行一段文本」的模型表达。
 */

export interface SearchHit {
  /** 命中所在的行。含义由调用方定义（见文件抬头）。 */
  row: number;
  /** 命中在该行**原文**里的起始位置。注意不是小写化之后的坐标。 */
  offset: number;
}

/** 一行文本被切成的片段。`hit` 为真的片段渲染成 `<mark>`。 */
export interface MarkPiece {
  text: string;
  /** 在原文里的起始位置。命中片段用它拼出 `data-hit`，与 SearchHit 对齐。 */
  offset: number;
  hit: boolean;
}

/**
 * 命中的 DOM 标识。跳转时用 `[data-hit="..."]` 一次 querySelector 就能找到那处
 * `<mark>`，不必把「当前是第几处」推进 React state ——那会让上千个段落
 * 每按一次 Enter 就重渲染一遍。
 */
export function hitKey(hit: SearchHit): string {
  return `${hit.row}:${hit.offset}`;
}

/**
 * 大小写不敏感匹配用的小写形式。
 *
 * ⚠ 只在**长度不变**时才用小写串做坐标计算。`toLowerCase()` 在个别字符上会
 * 改变长度（土耳其语 'İ' → 'i' + U+0307），此时小写串里的下标换算回原文就错位，
 * `<mark>` 会切在字的中间。老实现用 `toLocaleLowerCase` 且没有这道检查。
 * 长度一变就退回大小写敏感匹配：少认几个大小写变体，好过标错位置。
 */
function foldable(text: string): string | null {
  const lower = text.toLowerCase();
  return lower.length === text.length ? lower : null;
}

/** 一行文本里全部命中的起始位置（升序、不重叠）。 */
export function findMatches(text: string, needle: string): number[] {
  if (!text || !needle) return [];
  const hay = foldable(text) ?? text;
  const pin = hay === text ? needle : (foldable(needle) ?? needle);
  if (!pin) return [];
  const found: number[] = [];
  let at = hay.indexOf(pin);
  while (at >= 0) {
    found.push(at);
    at = hay.indexOf(pin, at + pin.length);
  }
  return found;
}

/**
 * 全部行里的全部命中，按「行序 → 行内位置」排好。
 * 这个顺序就是 ‹ › 与 Enter/Shift+Enter 的遍历顺序，也是「第 3 / 共 18 处」里
 * 那个 3 的含义。
 */
export function collectHits(rows: readonly string[], needle: string): SearchHit[] {
  const query = needle.trim();
  if (!query) return [];
  const hits: SearchHit[] = [];
  for (let row = 0; row < rows.length; row++) {
    for (const offset of findMatches(rows[row] ?? "", query)) {
      hits.push({ row, offset });
    }
  }
  return hits;
}

/**
 * 把一行文本切成交替的「普通 / 命中」片段。
 * 没有命中时返回单个整段片段——调用方据此直接返回原字符串，
 * 免得给每一句话都套一层没有意义的 `<span>`。
 */
export function splitMatches(text: string, needle: string): MarkPiece[] {
  const query = needle.trim();
  const matches = findMatches(text, query);
  if (!matches.length) return [{ text, offset: 0, hit: false }];

  const pieces: MarkPiece[] = [];
  let cursor = 0;
  for (const at of matches) {
    if (at > cursor) pieces.push({ text: text.slice(cursor, at), offset: cursor, hit: false });
    pieces.push({ text: text.slice(at, at + query.length), offset: at, hit: true });
    cursor = at + query.length;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), offset: cursor, hit: false });
  return pieces;
}

/** 命中之间循环步进。Enter 走到末尾回到第一处，Shift+Enter 反之。 */
export function stepHit(current: number, delta: number, total: number): number {
  if (total <= 0) return -1;
  const base = current < 0 ? (delta >= 0 ? -1 : 0) : current;
  return ((base + delta) % total + total) % total;
}

/** 命中计数文案。0 处时说清楚是「没找到」，不要只显示 0/0。 */
export function hitCountLabel(index: number, total: number): string {
  if (!total) return "无匹配";
  return `${index + 1}/${total}`;
}
