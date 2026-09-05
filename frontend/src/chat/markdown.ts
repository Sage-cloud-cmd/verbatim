/**
 * AI 回答正文的 Markdown 子集解析。
 *
 * 刻意**不引第三方 Markdown 库**，理由和老实现一样：回答是模型生成的文本，
 * 走 `innerHTML` 等于把注入面交给模型。这里只产出结构化的 token，
 * 由 React 渲染成真实元素（见 AnswerBody.tsx），任何一段文字都不会被当作 HTML。
 *
 * 支持的子集按「模型真的会用什么」来定，不追求完备：
 *   标题 `#`–`######` / 无序列表 `-` `*` `+` / 有序列表 `1.` `1)` /
 *   引用 `>` / 段落，行内支持 `**粗体**`、`` `代码` `` 和时间戳。
 *   ⚠ 表格未支持：老实现的表格出现在 **AI 笔记**（T4）里，回答几乎不用。
 *      T4 接手笔记时如果需要，在这里补一个 `table` block 即可，
 *      行内 token 那一层可以原样复用。
 *
 * 时间戳是这个模块存在的第二个理由：回答里的 `[mm:ss]` 与 `[HH:MM:SS - HH:MM:SS]`
 * 必须变成能跳转的按钮，而且必须走 T1 定下的 `<Timestamp>` + `seek()` 那一条路。
 * 识别规则与老实现 `appendWithTimestamps` 逐字一致（含 `-–—~～至` 六种范围分隔符），
 * 否则同一段回答在新旧页面里可点的位置会不一样。
 *
 * 本文件是纯函数、无 React、无 DOM，可以直接被 node --test 加载。
 */

/** `mm:ss` 或 `hh:mm:ss`，与老实现允许的位数一致（小时最多三位）。 */
const TIME = String.raw`\d{1,3}:\d{2}(?::\d{2})?`;

/**
 * 行内标记的单次扫描。三种标记用交替分支一起认，避免「先切粗体再切时间戳」
 * 那种多趟切分带来的边界错位。
 *
 * 捕获组：1=粗体整体 2=代码整体 3=时间戳整体 4=起点 5=终点
 */
const INLINE_SOURCE =
  `(\\*\\*[^*\\n]+\\*\\*)` +
  `|(\`[^\`\\n]+\`)` +
  `|(\\[\\s*(${TIME})(?:\\s*[-–—~～至]\\s*(${TIME}))?\\s*\\])`;

/** `mm:ss` / `hh:mm:ss` → 秒。解析不出来返回 null（调用方按普通文字处理）。 */
export function parseTimecode(value: string): number | null {
  const parts = value.split(":").map((part) => Number(part));
  if (parts.length < 2 || parts.length > 3) return null;
  if (parts.some((part) => !Number.isFinite(part))) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "strong"; tokens: InlineToken[] }
  | { kind: "code"; text: string }
  /** `raw` 保留原样，供解析失败或需要还原时使用。 */
  | { kind: "time"; start: number; end: number | null; raw: string };

/** 把一行（或一个单元格）切成行内 token。 */
export function tokenizeInline(input: string): InlineToken[] {
  const text = String(input ?? "");
  const out: InlineToken[] = [];
  const re = new RegExp(INLINE_SOURCE, "g");
  let last = 0;
  let match: RegExpExecArray | null;

  const pushText = (value: string) => {
    if (!value) return;
    const tail = out[out.length - 1];
    // 相邻纯文本合并，免得 React 拿到一串碎片。
    if (tail?.kind === "text") tail.text += value;
    else out.push({ kind: "text", text: value });
  };

  while ((match = re.exec(text)) !== null) {
    pushText(text.slice(last, match.index));
    if (match[1]) {
      // 粗体内部继续认时间戳：模型常写 **结论：[01:20] 他改了口径**。
      out.push({ kind: "strong", tokens: tokenizeInline(match[1].slice(2, -2)) });
    } else if (match[2]) {
      out.push({ kind: "code", text: match[2].slice(1, -1) });
    } else if (match[3] && match[4]) {
      const start = parseTimecode(match[4]);
      if (start === null) {
        pushText(match[3]);
      } else {
        const end = match[5] ? parseTimecode(match[5]) : null;
        out.push({ kind: "time", start, end, raw: match[3] });
      }
    }
    last = re.lastIndex;
  }
  pushText(text.slice(last));
  return out;
}

export type Block =
  | { kind: "heading"; level: number; tokens: InlineToken[] }
  | { kind: "list"; ordered: boolean; items: InlineToken[][] }
  | { kind: "quote"; lines: InlineToken[][] }
  | { kind: "para"; lines: InlineToken[][] };

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}\d{1,3}[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

/**
 * 把整段回答切成块。
 *
 * 段落里的换行**保留**（渲染成 `<br>`）而不是按 CommonMark 折成一行：
 * 模型经常用单换行分条陈述，折起来会把「三条并列的证据」挤成一坨。
 */
export function parseBlocks(markdown: string): Block[] {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const blocks: Block[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading?.[1] && heading[2] !== undefined) {
      blocks.push({
        kind: "heading",
        level: Math.min(6, heading[1].length),
        tokens: tokenizeInline(heading[2]),
      });
      index += 1;
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = bullet ? null : ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered);
      const items: InlineToken[][] = [];
      while (index < lines.length) {
        const current = lines[index] ?? "";
        const next = isOrdered ? ORDERED.exec(current) : BULLET.exec(current);
        if (!next) break;
        items.push(tokenizeInline(next[1] ?? ""));
        index += 1;
      }
      blocks.push({ kind: "list", ordered: isOrdered, items });
      continue;
    }

    const quote = QUOTE.exec(line);
    if (quote) {
      const collected: InlineToken[][] = [];
      while (index < lines.length) {
        const next = QUOTE.exec(lines[index] ?? "");
        if (!next) break;
        collected.push(tokenizeInline(next[1] ?? ""));
        index += 1;
      }
      blocks.push({ kind: "quote", lines: collected });
      continue;
    }

    const paragraph: InlineToken[][] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      if (!current.trim()) break;
      if (HEADING.test(current) || BULLET.test(current) || ORDERED.test(current)) break;
      if (QUOTE.test(current)) break;
      paragraph.push(tokenizeInline(current));
      index += 1;
    }
    blocks.push({ kind: "para", lines: paragraph });
  }

  return blocks;
}
