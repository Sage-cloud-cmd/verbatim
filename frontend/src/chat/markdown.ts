/**
 * AI 回答正文的 Markdown 子集解析。
 *
 * 刻意**不引第三方 Markdown 库**，理由和老实现一样：回答是模型生成的文本，
 * 走 `innerHTML` 等于把注入面交给模型。这里只产出结构化的 token，
 * 由 React 渲染成真实元素（见 AnswerBody.tsx），任何一段文字都不会被当作 HTML。
 *
 * 支持的子集按「模型真的会用什么」来定，不追求完备：
 *   标题 `#`–`######` / 无序列表 `-` `*` `+` / 有序列表 `1.` `1)` /
 *   引用 `>` / 表格 / 段落，行内支持 `**粗体**`、`` `代码` `` 和时间戳。
 *   表格是 T4（AI 笔记）加进来的：三份总结模板的 system prompt 里
 *   **两份直接点名要表格**（会议纪要的「行动项(事项/负责人/时间点)」、
 *   学习笔记的「概念/方法对比表」），通用模板也写着「能用表格就不用段落」。
 *   不认它的后果不是少一个样式，而是一屏 `| 事项 | 负责人 |` 的竖线糊在正文里。
 *   行内 token 那一层原样复用：单元格里的 `[mm:ss]` 照样可点。
 *
 * 时间戳是这个模块存在的第二个理由：回答里的 `[mm:ss]` 与 `[HH:MM:SS - HH:MM:SS]`
 * 必须变成能跳转的按钮，而且必须走 T1 定下的 `<Timestamp>` + `seek()` 那一条路。
 * 识别规则与老实现 `appendWithTimestamps` 逐字一致（含 `-–—~～至` 六种范围分隔符），
 * 否则同一段回答在新旧页面里可点的位置会不一样。
 *
 * 本文件是纯函数、无 React、无 DOM，可以直接被 node --test 加载。
 */

import { stripGeneratedArtifacts } from "./markdownArtifacts.ts";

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
  | { kind: "rule" }
  | { kind: "heading"; level: number; tokens: InlineToken[] }
  | { kind: "list"; ordered: boolean; items: InlineToken[][] }
  | { kind: "quote"; lines: InlineToken[][] }
  /**
   * 表格。`head` 是表头那一行的单元格，`rows` 是数据行。
   * 每个单元格都是一串行内 token，所以时间戳、粗体、行内代码在格子里照常生效。
   * 单元格数按表头对齐：多出来的丢弃、缺的补空，渲染时不必再判长度。
   */
  | { kind: "table"; head: InlineToken[][]; rows: InlineToken[][][] }
  | { kind: "para"; lines: InlineToken[][] };

const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const ORDERED = /^\s{0,3}\d{1,3}[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

/* ── 表格 ──────────────────────────────────────────────────────────────
 *
 * 判据是**表头 + 分隔行**两行一起看，不是「这行有竖线」。只看一行会把
 * 「耗时从 8s | 降到 40ms」这种正文误判成表格；而分隔行（`|---|---|`）
 * 是 GFM 表格里唯一不可能出现在散文里的东西，用它当锚点最稳。
 */

/** 切单元格：`\|` 是转义的竖线，不算分隔符。 */
function splitCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (char === "\\" && trimmed[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

const TABLE_DIVIDER_CELL = /^:?-{1,}:?$/;

function isTableRow(line: string | undefined): boolean {
  return typeof line === "string" && line.includes("|") && Boolean(line.trim());
}

function isTableDivider(line: string | undefined): boolean {
  if (!isTableRow(line)) return false;
  const cells = splitCells(line as string);
  return cells.length > 0 && cells.every((cell) => TABLE_DIVIDER_CELL.test(cell));
}

/**
 * 从 `index` 处尝试读一张表。不是表就返回 null（调用方继续按段落处理）。
 * 表格必须是「表头行 + 分隔行」开头，之后所有含竖线的行都算数据行。
 */
function readTable(
  lines: readonly string[],
  index: number,
): { block: Block; next: number } | null {
  const header = lines[index];
  if (!isTableRow(header) || isTableDivider(header)) return null;
  if (!isTableDivider(lines[index + 1])) return null;

  const head = splitCells(header as string);
  const width = head.length;
  const rows: InlineToken[][][] = [];
  let cursor = index + 2;
  while (cursor < lines.length && isTableRow(lines[cursor]) && !isTableDivider(lines[cursor])) {
    const cells = splitCells(lines[cursor] as string);
    // 对齐到表头宽度：多的丢、少的补空。渲染层因此永远拿到一个矩形。
    rows.push(
      Array.from({ length: width }, (_unused, column) => tokenizeInline(cells[column] ?? "")),
    );
    cursor += 1;
  }
  return {
    block: { kind: "table", head: head.map((cell) => tokenizeInline(cell)), rows },
    next: cursor,
  };
}

/**
 * 把整段回答切成块。
 *
 * 段落里的换行**保留**（渲染成 `<br>`）而不是按 CommonMark 折成一行：
 * 模型经常用单换行分条陈述，折起来会把「三条并列的证据」挤成一坨。
 */
export function parseBlocks(markdown: string): Block[] {
  const lines = stripGeneratedArtifacts(String(markdown ?? "")).split(/\r?\n/);
  const blocks: Block[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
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
        if (!next || RULE.test(current)) break;
        items.push(tokenizeInline(next[1] ?? ""));
        index += 1;
      }
      blocks.push({ kind: "list", ordered: isOrdered, items });
      continue;
    }

    const table = readTable(lines, index);
    if (table) {
      blocks.push(table.block);
      index = table.next;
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
      if (QUOTE.test(current) || RULE.test(current)) break;
      // 段落里突然开始一张表：必须在这里断开，否则表头会被吃进上一段。
      if (paragraph.length && readTable(lines, index)) break;
      paragraph.push(tokenizeInline(current));
      index += 1;
    }
    blocks.push({ kind: "para", lines: paragraph });
  }

  return blocks;
}
