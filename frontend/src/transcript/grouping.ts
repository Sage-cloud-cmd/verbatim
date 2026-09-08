/**
 * 阅读分段 —— 把逐句片段合并成可读的段落。
 *
 * **这是移植，不是重写，而且不允许重写。**
 *
 * 服务端 `videotranscriber/services/content.py` 的 `group_segments_for_reading`
 * 是同一套 Knuth–Plass 风格的 DP（同样的 targetSec=45 / targetW=320 /
 * hardSec=95 / hardW=650 / blockGap=6，同样的代价函数与断点奖励），
 * 而 TXT 导出走的正是它。两边只要有一处常数不同，用户就会看到
 * 「屏幕上分成 7 段，导出的 txt 是 9 段」——同一份内容两种断法，
 * 而且没有任何一处会报错。所以这份实现的正确性判据不是「读起来顺”，
 * 是**与后端逐字等价**。改这里必须同时改 content.py，并让两边的段落数在
 * 同一条真实转录上一致。
 *
 * 与老 `static/detail.js`（已删除）的 groupSegments 的差别只有两点，都不影响断点结果：
 *   1. 输出带一个**稳定的段落 key**（`p{首句下标}`）。老实现按数组下标认段落，
 *      于是任务轮询、翻译回填、保存片段之后重建一次，段落的展开态就全丢了
 *      （审计 H3）。key 绑在首句下标上，只要断点没变，展开态就跟着活下来。
 *   2. 顺带算出段落全文长度，省得渲染时为了判断「要不要折叠」再拼一次字符串。
 */
import type { Segment } from "../api/detail";

export interface ParagraphItem {
  segment: Segment;
  /** 在 task.segments 里的下标。跳转、编辑、译文回填全靠它。 */
  index: number;
}

export interface ReadingParagraph {
  /** `p{首句下标}`。跨重建稳定——展开态与滚动锚点都挂在它上面。 */
  key: string;
  start: number;
  firstIndex: number;
  items: ParagraphItem[];
  /** 段落全文字符数，供折叠阈值使用。 */
  length: number;
}

/* ── DP 参数（与 content.py 的 _PARA_* 逐字对应）──────────────────────── */
const TARGET_SECONDS = 45;
const TARGET_WEIGHT = 320;
const HARD_SECONDS = 95;
const HARD_WEIGHT = 650;
/** 超过这个秒数的静默直接切块，块与块之间不做 DP。 */
const BLOCK_GAP = 6;

const END_STRONG = "？?！!…";
const END_MED = "。.";
const END_WEAK = "，,、;；";

const TRANSITIONS = [
  "所以", "但是", "不过", "接下来", "接着", "首先", "其次", "再来", "最后",
  "总结一下", "另外", "回到", "我们再", "我们来", "第二", "第三", "换句话说",
  "举个例子", "比如说", "OK", "Okay", "So ", "Now ", "But ", "Next ",
  "First", "Finally", "Let's",
];

/**
 * 「读起来有多长」。中文按字计，英文按词计并乘 2 —— 一个英文单词占的阅读时间
 * 大致等于两个汉字。用字符数会让英文段落短得离谱。
 */
export function readingWeight(text: string): number {
  const cjk = text.match(/[一-鿿]/g)?.length ?? 0;
  const words = text.match(/[A-Za-z0-9]+/g)?.length ?? 0;
  return cjk + 2 * words;
}

/** 在这里断开有多划算：句末标点越强、停顿越长、下一句越像新话题，奖励越高。 */
function boundaryReward(tail: string, gap: number, nextText: string): number {
  let punctuation = 0;
  if (tail && END_STRONG.includes(tail)) punctuation = 5;
  else if (tail && END_MED.includes(tail)) punctuation = 2.5;
  else if (tail && END_WEAK.includes(tail)) punctuation = 0.8;

  let reward = punctuation + 1.5 * Math.min(Math.max(gap, 0), 4);
  const next = nextText.replace(/^[\s"“”「」『』]+/, "");
  if (next && TRANSITIONS.some((word) => next.startsWith(word))) reward += 2;
  return reward;
}

/** 一个连续块内部的全局最优断法。O(n²) DP，但块被 6 秒静默切过，n 通常很小。 */
function segmentBlock(block: ParagraphItem[]): ParagraphItem[][] {
  const n = block.length;
  if (n === 0) return [];

  const starts = block.map((item) => Number(item.segment.start) || 0);
  const ends = block.map((item, i) => Number(item.segment.end) || (starts[i] ?? 0));
  const texts = block.map((item) => String(item.segment.text || "").trim());
  const weights = texts.map(readingWeight);

  const best: number[] = [0, ...Array<number>(n).fill(Infinity)];
  const cut = Array<number>(n + 1).fill(0);

  for (let i = 1; i <= n; i++) {
    let weight = 0;
    for (let j = i - 1; j >= 0; j--) {
      weight += weights[j] ?? 0;
      const duration = (ends[i - 1] ?? 0) - (starts[j] ?? 0);
      // 一段跨了近两分钟还没找到更优解，再往回找只会更差。
      if (duration > 110 && i - j > 1) break;
      const size = Math.max(duration / TARGET_SECONDS, weight / TARGET_WEIGHT);
      let cost = 12 * (size - 1) ** 2;
      // 孤儿短段的惩罚。整篇只有一段时豁免，否则单句转录会被判 6 分。
      if (size < 0.35 && !(j === 0 && i === n)) cost += 6;
      if (duration > HARD_SECONDS || weight > HARD_WEIGHT) cost += 999;
      if (i < n) {
        cost -= boundaryReward(
          (texts[i - 1] ?? "").slice(-1),
          (starts[i] ?? 0) - (ends[i - 1] ?? 0),
          texts[i] ?? "",
        );
      }
      const candidate = (best[j] ?? Infinity) + cost;
      if (candidate < (best[i] ?? Infinity)) {
        best[i] = candidate;
        cut[i] = j;
      }
    }
  }

  const bounds: Array<[number, number]> = [];
  let i = n;
  while (i > 0) {
    const from = cut[i] ?? 0;
    bounds.push([from, i]);
    i = from;
  }
  return bounds.reverse().map(([from, to]) => block.slice(from, to));
}

function toParagraph(items: ParagraphItem[]): ReadingParagraph {
  const first = items[0];
  const firstIndex = first ? first.index : 0;
  let length = 0;
  for (const item of items) length += String(item.segment.text || "").trim().length + 1;
  return {
    key: `p${firstIndex}`,
    start: first ? Number(first.segment.start) || 0 : 0,
    firstIndex,
    items,
    length: Math.max(0, length - 1),
  };
}

/**
 * 分段的两级优先级（与后端 `reading_paragraphs` 相同）：
 *
 *   1. 任务里存了 AI 语义断点（「智能分段」写的 `paragraphs` = 每段首句下标）
 *      → 直接按断点切，不跑 DP。用户花了一次 AI 调用换来的断法，
 *        本地启发式没有资格覆盖它。
 *   2. 否则跑本地 DP。
 */
export function groupSegments(
  segments: readonly Segment[],
  storedParagraphs?: readonly number[] | null,
): ReadingParagraph[] {
  if (segments.length === 0) return [];

  const stored = Array.isArray(storedParagraphs)
    ? [
        ...new Set(
          storedParagraphs.filter(
            (value) => Number.isInteger(value) && value >= 0 && value < segments.length,
          ),
        ),
      ].sort((a, b) => a - b)
    : [];

  if (stored.length) {
    // 断点表可能不含 0（服务端只回「换段处」），补上首句否则第一段会丢。
    if (stored[0] !== 0) stored.unshift(0);
    const paragraphs: ReadingParagraph[] = [];
    for (let b = 0; b < stored.length; b++) {
      const from = stored[b] ?? 0;
      const to = b + 1 < stored.length ? (stored[b + 1] ?? segments.length) : segments.length;
      if (to <= from) continue;
      const items: ParagraphItem[] = [];
      for (let k = from; k < to; k++) {
        const segment = segments[k];
        if (segment) items.push({ segment, index: k });
      }
      if (items.length) paragraphs.push(toParagraph(items));
    }
    if (paragraphs.length) return paragraphs;
  }

  // 先按超长静默切块，再在块内选全局最优。
  const blocks: ParagraphItem[][] = [];
  let current: ParagraphItem[] = [];
  let previousEnd = 0;
  segments.forEach((segment, index) => {
    const start = Number(segment.start) || 0;
    if (current.length && start - previousEnd > BLOCK_GAP) {
      blocks.push(current);
      current = [];
    }
    current.push({ segment, index });
    previousEnd = Number(segment.end) || start;
  });
  if (current.length) blocks.push(current);

  const paragraphs: ReadingParagraph[] = [];
  for (const block of blocks) {
    for (const items of segmentBlock(block)) paragraphs.push(toParagraph(items));
  }
  return paragraphs;
}

/**
 * 折叠阈值：**一段超过 20 句才允许折叠**。
 *
 * 上一版沿用老实现的「全文超过 280 字」。在真实转录上那等于「全部折叠」——
 * 实测 600 句的任务分成 38 段，**38 段全部默认折叠**，每段只露 6 行，
 * 屏幕上看得见的正文不到四成。而阅读分段的 DP 本来就是按「读起来多长」
 * 切的（targetSec 45 / targetW 320），切出来的每一段本来就该是一口气读完的
 * 长度——对它们做折叠，折的是**正常段落**，不是超长段落。
 *
 * 换成句数而不是字数，理由是「折叠」要防的是「一段长到把下一段挤出屏幕」，
 * 而屏幕上占几行由句数说得更稳：同样 800 字，中文和英文的行数差近一倍
 * （这正是 readingWeight 存在的原因）。句数则不受语种影响。
 *
 * 20 这个数：DP 的硬上限是 95 秒 / 权重 650，按 1.2–3 秒一句折算，正常段落
 * 落在 8–18 句；20 句以上的段落只可能来自「智能分段（AI）」给的大断点，
 * 或一整段没有标点的连读——那才是真正需要「先收起来」的东西。
 * 实测 j2-video（600 句）在这条阈值下默认折叠 0 段。
 */
export const COLLAPSE_MIN_SENTENCES = 20;

/**
 * 段落全文字数的旧阈值。**已不再用于折叠判定**，保留只是因为
 * `ReadingParagraph.length` 仍然要算出来（复制本段、导出对齐都要用）。
 * @deprecated 用 COLLAPSE_MIN_SENTENCES 判断折叠。
 */
export const COLLAPSE_THRESHOLD = 280;

/** 这一段要不要给「展开 / 收起」的入口。 */
export function collapsible(paragraph: ReadingParagraph): boolean {
  return paragraph.items.length > COLLAPSE_MIN_SENTENCES;
}

export function paragraphText(paragraph: ReadingParagraph): string {
  return paragraph.items
    .map((item) => String(item.segment.text || "").trim())
    .filter(Boolean)
    .join(" ");
}

/**
 * 每段首句的开始时间，升序。播放跟随高亮用它做二分查找 —— 老实现每次
 * `timeupdate` 都把全部 `.sent` 和 `.para` 扫一遍（审计 H5，约 8 次/秒），
 * 而这里只需要一次 O(log n) 的比较，且只有下标真的变了才碰 DOM。
 */
export function segmentStarts(segments: readonly Segment[]): number[] {
  return segments.map((segment) => Number(segment.start) || 0);
}

/**
 * 找出 `seconds` 落在第几句。返回 -1 表示还没开始播到第一句。
 *
 * 判据只用 start：片段之间可能有空隙（静默），用 end 判会让播放头落在空隙里时
 * 高亮突然消失又出现。落在空隙里就沿用上一句，这与用户的直觉一致。
 */
export function findSegmentAt(starts: readonly number[], seconds: number): number {
  if (!starts.length || !Number.isFinite(seconds)) return -1;
  if (seconds < (starts[0] ?? 0)) return -1;
  let low = 0;
  let high = starts.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((starts[mid] ?? 0) <= seconds) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}
