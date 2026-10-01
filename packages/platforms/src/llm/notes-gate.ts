import type { SegmentInput } from "@verbatim/contract";
import { type NotesPlan, notesPlan, textUnits } from "./notes-plan";

/** A time in any form the notes write it, with or without brackets. */
const ANY_STAMP = /\[?\d{1,2}:\d{2}(?::\d{2})?\]?/g;
/** A time in square brackets: the form the web page turns into a link. */
const LINK_STAMP = /\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g;
const LIST_ITEM = /^\s*(?:[-*+]\s+|\d+[.)]\s+|\d+、\s*)(.*)$/;
const H2 = /^##\s+\S/;
const H3 = /^###\s+\S/;

/** Every `[m:ss]`, `mm:ss` or `h:mm:ss` time in the text, in seconds. */
export function notesTimestamps(markdown: string): number[] {
  return [...markdown.matchAll(/\[?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]?/g)].map(
    ([, h, m, s]) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s),
  );
}

/**
 * Length of notes (or of one line) in `textUnits`, the measure the budget is set in: timestamps
 * dropped; Markdown marks, punctuation and spaces count nothing; an English term or quote counts
 * by the word, not by the letter.
 */
export function notesLength(markdown: string): number {
  return textUnits(markdown.replace(ANY_STAMP, ""));
}

const normalizeUnit = (value: string) => value.replace(/[^0-9A-Za-z一-鿿]+/g, "").toLowerCase();

/** "Notes" that are the transcript with bullets in front: most lines are copied word for word. */
function looksLikeTranscriptCopy(markdown: string, clean: readonly SegmentInput[]): boolean {
  const source = clean.map((s) => normalizeUnit(s.text)).filter((unit) => unit.length >= 10);
  if (source.length < 3) return false;
  const lines = markdown
    .split("\n")
    .map((raw) =>
      normalizeUnit(
        raw
          .replace(/^\s*(?:#{1,6}|[-*+] |\d+[.)] )/, "")
          .trim()
          .replace(/\[?\d{1,2}:\d{2}(?::\d{2})?\]?/g, ""),
      ),
    )
    .filter((unit) => unit.length >= 10);
  if (lines.length < 3) return false;
  const copied = lines.filter((unit) =>
    source.some((line) => unit === line || (unit.length >= 16 && line.includes(unit))),
  ).length;
  return copied >= 3 && copied / lines.length >= 0.45;
}

/**
 * The first bracketed time that no transcript line starts at (within 3 s) or that lies past the
 * end, as written; null when every one checks out. Times in running text (「10:30 开会」) are
 * not links and are not checked.
 */
function strayTimestamp(markdown: string, clean: readonly SegmentInput[]): string | null {
  const endMs = clean.at(-1)?.endMs ?? 0;
  const starts = new Set(clean.map((s) => Math.floor(s.startMs / 1000)));
  for (const [text, h, m, s] of markdown.matchAll(LINK_STAMP)) {
    const seconds = Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s);
    const near = [-3, -2, -1, 0, 1, 2, 3].some((d) => starts.has(seconds + d));
    if (!near || seconds * 1000 > endMs + 2000) return text;
  }
  return null;
}

/**
 * Why these notes must not be saved, or null when they pass: too short, no structure, no summary
 * or key points, a copy of the transcript, too few timestamps for the length, a timestamp the
 * transcript does not have, or the middle or the end of the video left out.
 */
export function notesQualityProblem(
  markdown: string,
  clean: readonly SegmentInput[],
): string | null {
  if (markdown.trim().length < 60) return "内容过短";
  if ((markdown.match(/^##\s+\S/gm) ?? []).length < 2) return "缺少多级主题结构";
  if (!/^##\s+.*(?:总结|概览|概要)/m.test(markdown)) return "缺少内容总结";
  if (!/^##\s+.*要点/m.test(markdown)) return "缺少要点";
  if (looksLikeTranscriptCopy(markdown, clean)) return "逐字复述转录过多，缺少综合提炼";
  const stamps = notesTimestamps(markdown);
  // Never more than the fewest key points the tier asks for: a 1-point note is a whole note.
  const bySegments = clean.length < 8 ? 1 : clean.length < 40 ? 2 : 3;
  const needed = Math.min(bySegments, notesPlan(clean).points.min);
  if (stamps.length < needed) return "缺少可追溯时间戳";
  const stray = strayTimestamp(markdown, clean);
  if (stray !== null) return `时间戳对不上转录（如 ${stray}）`;
  const endMs = clean.at(-1)?.endMs ?? 0;
  const endSeconds = Math.floor(endMs / 1000);
  if (endSeconds >= 180 && Math.max(0, ...stamps) < Math.floor(endSeconds * 0.65)) {
    return "没有覆盖视频后半段";
  }
  const inMiddle = (seconds: number) => seconds * 3000 >= endMs && seconds * 3000 < endMs * 2;
  if (endMs >= 600_000 && !stamps.some(inMiddle)) return "没有覆盖视频中段";
  return null;
}

/** The lines of the first `##` section whose title matches, up to the next `#` or `##`. */
function section(lines: readonly string[], title: RegExp): string[] {
  const start = lines.findIndex((line) => H2.test(line) && title.test(line));
  if (start < 0) return [];
  const end = lines.findIndex((line, i) => i > start && /^#{1,2}\s/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

function listItems(lines: readonly string[]): string[] {
  return lines.flatMap((line) => {
    const item = LIST_ITEM.exec(line)?.[1]?.trim();
    return item ? [item] : [];
  });
}

const SUMMARY_OPENERS = /^(本视频|这段|视频中|在这期|本期|这期|该视频)/;
const RETELLING_OPENERS = /^(他|她|主持人|嘉宾|说话人|受访者|提到|表示|首先|然后)/;

function bigrams(text: string): Set<string> {
  const chars = Array.from(
    text
      .replace(ANY_STAMP, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, ""),
  );
  return new Set(chars.slice(1).map((c, i) => `${chars[i]}${c}`));
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared++;
  return shared / (a.size + b.size - shared);
}

/** Pairs of items whose character bigrams overlap by 0.6 or more (Jaccard), in reading order. */
function repeatedPairs(items: readonly string[]): { a: string; b: string; similarity: number }[] {
  const entries = items
    .map((text) => ({ text, grams: bigrams(text) }))
    .filter((entry) => entry.grams.size > 0);
  return entries.flatMap((a, i) =>
    entries.slice(i + 1).flatMap((b) => {
      const similarity = jaccard(a.grams, b.grams);
      return similarity >= 0.6 ? [{ a: a.text, b: b.text, similarity }] : [];
    }),
  );
}

const snippet = (text: string) => {
  const chars = Array.from(text.replace(ANY_STAMP, "").trim());
  return chars.length > 12 ? `${chars.slice(0, 12).join("")}…` : chars.join("");
};

/** Markdown tables as runs of `|` lines: data rows (header and separator excluded) and columns. */
function tables(lines: readonly string[]): { rows: number; columns: number }[] {
  const found: { rows: number; columns: number }[] = [];
  let run: string[] = [];
  const close = () => {
    const [header] = run;
    if (header !== undefined) {
      const columns = header.replace(/^\|/, "").replace(/\|$/, "").split("|").length;
      const rows = run.slice(1).filter((line) => !/^\|[\s:|-]+$/.test(line)).length;
      found.push({ rows, columns });
    }
    run = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("|")) run.push(line);
    else close();
  }
  close();
  return found;
}

/**
 * Where the notes overrun the plan, each with what was measured — empty when they fit. These
 * notes are still usable, so they are compressed rather than rejected.
 */
export function notesShapeProblems(markdown: string, plan: NotesPlan): string[] {
  const problems: string[] = [];
  const lines = markdown.split("\n");
  const chapterMax = plan.chapters?.max ?? 0;

  const length = notesLength(markdown);
  if (length > plan.budget * 1.2) {
    problems.push(`写了约 ${Math.round(length)} 字，上限 ${plan.budget}`);
  }

  const points = listItems(section(lines, /要点/)).length;
  if (points > plan.points.max) problems.push(`要点 ${points} 条，上限 ${plan.points.max}`);
  const items = listItems(lines);
  const itemMax = plan.points.max + chapterMax * (plan.chapters?.per ?? 0) + plan.quotes;
  if (items.length > itemMax) problems.push(`全文共 ${items.length} 条，上限 ${itemMax}`);

  const sectionMax = 2 + (plan.chapters ? 1 : 0) + (plan.quotes > 0 ? 1 : 0);
  const h2 = lines.filter((line) => H2.test(line)).length;
  if (h2 > sectionMax) problems.push(`用了 ${h2} 个 ## 小节，最多 ${sectionMax} 个`);
  const h3 = lines.filter((line) => H3.test(line)).length;
  if (h3 > chapterMax) problems.push(`用了 ${h3} 个 ### 章节，最多 ${chapterMax} 个`);

  const long = items.map(notesLength).filter((units) => units > 40);
  if (long.length > 1) {
    problems.push(`有 ${long.length} 条超过 40 字（最长约 ${Math.round(Math.max(...long))} 字）`);
  }

  const summary = section(lines, /总结|概览|概要/)
    .map((line) => line.replace(LIST_ITEM, "$1").trim())
    .filter((line) => line !== "")
    .join("");
  const summaryUnits = notesLength(summary);
  if (summaryUnits > 50) problems.push(`一句话总结写了约 ${Math.round(summaryUnits)} 字，上限 40`);
  const opener = SUMMARY_OPENERS.exec(summary.replace(/^[*_\s]+/, ""))?.[1];
  if (opener) problems.push(`一句话总结以「${opener}」开头，应直接说结论`);
  if (/\[(?:\d{1,2}:)?\d{1,2}:\d{2}\]/.test(summary)) problems.push("一句话总结带了时间戳");

  const retelling = items
    .map((item) => RETELLING_OPENERS.exec(item.replace(ANY_STAMP, "").replace(/^[*_\s]+/, ""))?.[1])
    .filter((word) => word !== undefined);
  if (retelling.length > 1) {
    problems.push(`有 ${retelling.length} 条以「${retelling[0]}」这类转述词开头`);
  }

  const repeats = repeatedPairs(items);
  const [first] = repeats;
  if (first) {
    const example = `如「${snippet(first.a)}」和「${snippet(first.b)}」`;
    const similarity = first.similarity.toFixed(2);
    problems.push(`有 ${repeats.length} 对条目意思重复（${example}，相似度 ${similarity}）`);
  }

  for (const { rows, columns } of tables(lines)) {
    if (rows < 3) problems.push(`表格只有 ${rows} 行数据，不到 3 行应改用要点`);
    if (columns > 4) problems.push(`表格有 ${columns} 列，最多 4 列`);
  }
  return problems;
}
