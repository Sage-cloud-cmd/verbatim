import type { SegmentInput } from "@verbatim/contract";
import { findTimeMarks, type TimeMark as TimeMarkWritten } from "@verbatim/core";
import { type NotesPlan, notesPlan, textUnits } from "./notes-plan";

/** A time in any form the notes write it, with or without brackets. */
const ANY_STAMP = /\[?\d{1,2}:\d{2}(?::\d{2})?\]?/g;
/** A time in square brackets: the form the web page turns into a link. */
const LINK_STAMP = /\[(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]/g;
const TIME = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}`;
/** `[00:09 ~ 00:34]`: where a section starts and ends, as its heading carries it. */
const RANGE_STAMP = new RegExp(String.raw`\[(${TIME})\s*[~～\-–—至到]\s*(${TIME})\]`, "g");
const LIST_ITEM = /^\s*(?:[-*+]\s+|\d+[.)]\s+|\d+、\s*)(.*)$/;
const HEADING = /^#{1,6}\s/;
const H1 = /^#\s+\S/;
const H2 = /^##\s+\S/;
const H3 = /^###\s+\S/;
const TABLE_ROW = /^\s*\|/;
const CODE_FENCE = /^\s*(?:```|~~~)/;
/**
 * A first `##` heading that holds the overview, as notes before the notes title wrote it: 概览 or
 * 概要 even with a stray time, 总结 only without one (「## 实验总结 [00:12]」 is a section).
 */
const isOverviewHeading = (line: string) =>
  /概览|概要/.test(line) || (/总结/.test(line) && linkStamps(line).length === 0);
/** `##` headings without a time that are not sections of the video: 概览, and 总结 at the end. */
const NOT_A_SECTION = /概览|概要|总结|结论|启发|收获/;

/** Every `[m:ss]`, `mm:ss` or `h:mm:ss` time in the text, in seconds. */
export function notesTimestamps(markdown: string): number[] {
  return [...markdown.matchAll(/\[?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]?/g)].map(
    ([, h, m, s]) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s),
  );
}

const seconds = (time: string) =>
  time.split(":").reduce((total, part) => total * 60 + Number(part), 0);

type TimeMark = { text: string; at: number; start: number; end: number | null };

/** The times a reader can click — `[mm:ss]` and `[mm:ss ~ mm:ss]` — in the order written. */
function timeMarks(text: string): TimeMark[] {
  const ranges = [...text.matchAll(RANGE_STAMP)].map(([whole, from = "", to = ""], i, all) => ({
    text: whole,
    at: all[i]?.index ?? 0,
    start: seconds(from),
    end: seconds(to),
  }));
  const singles = [...text.matchAll(LINK_STAMP)].map((match) => ({
    text: match[0],
    at: match.index ?? 0,
    start: seconds(match[0].slice(1, -1)),
    end: null,
  }));
  return [...ranges, ...singles].sort((a, b) => a.at - b.at);
}

/** Where the clickable times start, in seconds. */
function linkStamps(text: string): number[] {
  return timeMarks(text).map(({ start }) => start);
}

/** `00:01:30` → `01:30`: an hour mark that is zero, dropped; anything else as it is. */
const shortTime = (time: string) => time.replace(/^0{1,2}:(?=\d{2}:\d{2}$)/, "");

/**
 * The clickable times with a zero hour dropped: `[00:00:06 ~ 00:01:30]` → `[00:06 ~ 01:30]`.
 * Models copy the transcript's `[HH:MM:SS]` lines; under an hour the hour only adds noise.
 */
export function withShortTimes(markdown: string): string {
  return markdown
    .replace(RANGE_STAMP, (whole, from: string, to: string) => {
      const middle = whole.slice(1 + from.length, whole.length - 1 - to.length);
      return `[${shortTime(from)}${middle}${shortTime(to)}]`;
    })
    .replace(LINK_STAMP, (whole) => `[${shortTime(whole.slice(1, -1))}]`);
}

/**
 * Section ranges with the gaps between them closed: a section that ends before the next one
 * starts ends where it starts — `[02:50 ~ 03:35]` then `[04:32 ~ 05:35]` makes the first
 * `[02:50 ~ 04:32]`. Models move a stretch they summed up elsewhere out of the ranges (10-01,
 * qwen3.8-max, twice), and a click range with a hole in it reads as if that stretch was skipped.
 * Overlapping or out-of-order ranges are left as written.
 */
export function withContiguousRanges(markdown: string): string {
  const lines = markdown.split("\n");
  const sections: { index: number; range: RegExpExecArray }[] = [];
  for (const [index, line] of lines.entries()) {
    const range = H2.test(line) ? [...line.matchAll(RANGE_STAMP)][0] : undefined;
    if (range) sections.push({ index, range });
  }
  for (const [i, { index, range }] of sections.entries()) {
    const [whole, , to = ""] = range;
    const nextFrom = sections[i + 1]?.range[1];
    if (nextFrom === undefined || seconds(to) >= seconds(nextFrom)) continue;
    const at = range.index + whole.length - 1 - to.length;
    const line = lines[index] ?? "";
    lines[index] = `${line.slice(0, at)}${nextFrom}${line.slice(at + to.length)}`;
  }
  return lines.join("\n");
}

/** A fence line some models wrap their whole answer in: bare, or marked as Markdown. */
const WRAPPER_OPEN = /^\s*(`{3,}|~{3,})\s*(?:markdown|md)?\s*$/i;

/**
 * The notes in a model's answer, without what some models put around them: a code fence wrapping
 * the whole answer (saved as it is, the notes render as one grey block) and whatever comes before
 * the notes title (「好的，以下是笔记：」). Nothing else is touched: fences inside the notes are
 * code. Null while there is no heading — the text so far may still be such a lead-in.
 *
 * It reads an answer still arriving as well as a finished one, so a draft shows neither the fence
 * nor the lead-in. Notes without a title (a 概览 paragraph, then `##` sections) keep what stands
 * above their first heading: that is their overview.
 */
export function notesOnly(answer: string): string | null {
  const lines = answer.split("\n");
  const head = lines.findIndex((line) => HEADING.test(line));
  if (head < 0) return null;
  // A fence still open where the first heading stands is the wrapper; the notes start after it.
  const fences = lines
    .slice(0, head)
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => CODE_FENCE.test(line));
  const opener = fences.length % 2 === 1 ? fences.at(-1) : undefined;
  const fence = WRAPPER_OPEN.exec(opener?.line ?? "")?.[1]?.[0];
  const titled = H1.test(lines[head] ?? "");
  const body = lines.slice(titled ? head : fence === undefined ? 0 : (opener?.index ?? 0) + 1);
  if (fence !== undefined) {
    // The wrapper's own closing fence goes when nothing follows it: the last of an odd number of
    // fences after the opener (the others pair up as code blocks), or one still arriving.
    const last = body.findLastIndex((line) => line.trim() !== "");
    const end = (body[last] ?? "").trim();
    const marks = end !== "" && end.replaceAll(fence, "") === "" ? end.length : 0;
    const paired = body.filter((line) => CODE_FENCE.test(line)).length % 2 === 0;
    if (marks > 0 && (marks < 3 || !paired)) body.length = last;
  }
  return body.join("\n").trim();
}

/**
 * Length of notes (or of one line) in `textUnits`, the measure the plan's length is set in:
 * timestamps dropped; Markdown marks, punctuation and spaces count nothing; an English term or
 * quote counts by the word, not by the letter.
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
 * The first clickable time that no transcript line starts at (within 3 s) or that lies past the
 * end, as written; null when every one checks out. A range must also end after it starts and not
 * past the end of the video. Times in running text (「10:30 开会」) are not links and are not
 * checked.
 */
function strayTimestamp(markdown: string, clean: readonly SegmentInput[]): string | null {
  const endSeconds = (clean.at(-1)?.endMs ?? 0) / 1000;
  const starts = new Set(clean.map((s) => Math.floor(s.startMs / 1000)));
  const pastEnd = (time: number) => time > endSeconds + 2;
  for (const { text, start, end } of timeMarks(markdown)) {
    const near = [-3, -2, -1, 0, 1, 2, 3].some((d) => starts.has(start + d));
    if (!near || pastEnd(start)) return text;
    if (end !== null && (end <= start || pastEnd(end))) return text;
  }
  return null;
}

const listText = (line: string) => line.replace(LIST_ITEM, "$1").trim();

/**
 * The 概览 and the lines it spans (`from` to `to`, title or heading included): the paragraph under
 * the notes title, above the first `##` — or, as notes before the title wrote it, a first `##`
 * section called 概览, 概要 or 总结. `heading` is the title or that heading line, "" when none.
 */
function overviewOf(lines: readonly string[]): {
  text: string;
  heading: string;
  at: number;
  from: number;
  to: number;
} {
  const firstH2 = lines.findIndex((line) => H2.test(line));
  const top = firstH2 < 0 ? lines.length : firstH2;
  const titleAt = lines.findIndex((line, i) => i < top && H1.test(line));
  const title = lines[titleAt] ?? "";
  const lede = lines
    .slice(0, top)
    .filter((line) => !HEADING.test(line))
    .map(listText)
    .filter((line) => line !== "");
  if (lede.length > 0) return { text: lede.join(""), heading: title, at: -1, from: 0, to: top };
  const first = lines[firstH2] ?? "";
  if (firstH2 >= 0 && isOverviewHeading(first)) {
    const next = lines.findIndex((line, i) => i > firstH2 && /^#{1,2}\s/.test(line));
    const to = next < 0 ? lines.length : next;
    const text = lines
      .slice(firstH2 + 1, to)
      .map(listText)
      .filter((line) => line !== "")
      .join("");
    return { text, heading: first, at: firstH2, from: firstH2, to };
  }
  return { text: "", heading: title, at: -1, from: 0, to: top };
}

/**
 * The `##` headings that are sections of the video, as written: every one with a time, and the
 * others unless they are the 概览 or the 总结 at the end — 「## 实验结论 [03:00]」 is a section.
 */
function sectionHeadings(lines: readonly string[]): string[] {
  const { at } = overviewOf(lines);
  return lines.filter(
    (line, i) =>
      H2.test(line) && i !== at && (linkStamps(line).length > 0 || !NOT_A_SECTION.test(line)),
  );
}

/**
 * The section whose time starts latest, as its heading carries it (read like the page, the export
 * and MCP read it: `findTimeMarks`): where it ends in seconds and as written, null for a single
 * time. Null when no section heading has a time.
 */
function lastSection(lines: readonly string[]): { end: number | null; written: string } | null {
  const marks = sectionHeadings(lines).flatMap((line) => findTimeMarks(line).slice(0, 1));
  const last = marks.reduce<TimeMarkWritten | null>(
    (latest, mark) => (latest === null || mark.startMs >= latest.startMs ? mark : latest),
    null,
  );
  if (last === null) return null;
  return { end: last.end === null ? null : seconds(last.end), written: last.end ?? last.start };
}

/**
 * Why these notes must not be saved, or null when they pass: too short, no structure, no 概览, a
 * copy of the transcript, section headings without times, a time the transcript does not have,
 * the middle or the back half of the video left out, or sections that stop before the video does.
 * Each of these needs the transcript to fix, so the notes are written again rather than revised.
 *
 * Times belong on the section headings only, so only those count as the notes' structure: notes in
 * the old shape (a time after every bullet under 要点/经过) fail here.
 *
 * A part of the video is covered by a range `[起 ~ 止]` that reaches into it, or by a single time
 * that lies in it — no section has to start there (one running 03:40 ~ 08:19 of twelve minutes
 * covers the whole middle third). For single times the back half counts from half way, not two
 * thirds as when every bullet had a time: a section starts where its topic does, and the last one
 * of the 5:35 interview the user approved starts at 64 %.
 *
 * The section that starts last must run to the end: to the last transcript line, give or take 3 %
 * of the length (3 s at least, 30 s at most). A closing word or two left out (「下节课见」) is not
 * an answer cut off; failing the whole notes for it left a lesson with none (2026-10-26: a 9:04
 * lesson whose notes ran to 08:51).
 * An answer cut off after an earlier heading stops where the next section would have begun; this
 * is the second look at that, after the chat client's own. A last heading with a single time is
 * not judged.
 */
export function notesQualityProblem(
  markdown: string,
  clean: readonly SegmentInput[],
): string | null {
  const plan = notesPlan(clean);
  const lines = markdown.split("\n");
  if (markdown.trim().length < 60) return "内容过短";
  if (!lines.some((line) => H2.test(line))) return "缺少多级主题结构";
  if (overviewOf(lines).text === "") return "缺少概览";
  if (looksLikeTranscriptCopy(markdown, clean)) return "逐字复述转录过多，缺少综合提炼";
  // A one-section note is a whole note when the plan asks for one or two.
  const stamped = sectionHeadings(lines).filter((line) => linkStamps(line).length > 0).length;
  if (stamped < (plan.sections.min >= 2 ? 2 : 1)) return "小节标题缺少时间";
  const stray = strayTimestamp(markdown, clean);
  if (stray !== null) return `时间戳对不上转录（如 ${stray}）`;
  const marks = timeMarks(markdown);
  const endMs = clean.at(-1)?.endMs ?? 0;
  const endSeconds = Math.floor(endMs / 1000);
  const half = Math.floor(endSeconds * 0.5);
  const pastHalf = ({ start, end }: TimeMark) => (end === null ? start >= half : end > half);
  if (endSeconds >= 180 && !marks.some(pastHalf)) return "没有覆盖视频后半段";
  const inMiddle = ({ start, end }: TimeMark) =>
    end === null
      ? start * 3000 >= endMs && start * 3000 < endMs * 2
      : start * 3000 < endMs * 2 && end * 3000 > endMs;
  if (endMs >= 600_000 && !marks.some(inMiddle)) return "没有覆盖视频中段";
  const last = lastSection(lines);
  const lastLine = Math.floor((clean.at(-1)?.startMs ?? 0) / 1000);
  const slack = Math.min(30, Math.max(3, Math.round(endSeconds * 0.03)));
  if (last !== null && last.end !== null && last.end < lastLine - slack) {
    return `最后一节只写到 ${last.written}，没有写到视频结尾`;
  }
  return null;
}

/**
 * What the reader reads line by line: list items and paragraph lines, not headings, tables or
 * code blocks (`git push origin main` and `git pull origin main` are two commands, not a repeat).
 */
function passages(lines: readonly string[]): { text: string; item: boolean }[] {
  let code = false;
  return lines.flatMap((line) => {
    if (CODE_FENCE.test(line)) {
      code = !code;
      return [];
    }
    if (code || HEADING.test(line) || TABLE_ROW.test(line)) return [];
    const item = LIST_ITEM.exec(line)?.[1];
    const text = (item ?? line.replace(/^\s*>\s?/, "")).trim();
    return text === "" ? [] : [{ text, item: item !== undefined }];
  });
}

/** Each `##` heading but the 概览's, with the number of top-level list items under it. */
function sectionItems(lines: readonly string[]): { heading: string; items: number }[] {
  const { at } = overviewOf(lines);
  const found: { heading: string; at: number; items: number }[] = [];
  let code = false;
  lines.forEach((line, i) => {
    if (CODE_FENCE.test(line)) code = !code;
    else if (code) return;
    else if (H2.test(line)) found.push({ heading: line, at: i, items: 0 });
    else if (LIST_ITEM.test(line) && !/^\s{2}/.test(line.replace(/\t/g, "  "))) {
      const current = found.at(-1);
      if (current) current.items++;
    }
  });
  return found.filter((section) => section.at !== at);
}

const OVERVIEW_OPENERS = /^(本视频|这段|视频中|在这期|本期|这期|该视频|这个视频)/;
/**
 * "She said…", "the host asks…": retelling who said what instead of what was said. A bare 她/他
 * is not one — notes about someone's story naturally start with her or him — and neither is a
 * bare 主持人 or 嘉宾: 「**主持人认为妈妈是对的**」 says whose view it is, which notes should.
 */
const RETELLING_OPENERS =
  /^((?:他|她|主持人|嘉宾|说话人|受访者|讲述者|讲者|作者|博主|UP主|up主)(?:提到|说|表示|指出|谈到|坦言|问|回答|补充|介绍)|提到|表示|首先|然后)/;
/**
 * 「对话里提到」「视频中说」, anywhere in a passage: telling what the recording does instead of what
 * was said. The second real run put 「对话里确认」 and 「对话里提到」 right after its bold labels.
 */
const RECORDING_TELLS =
  /(?:对话|视频|节目|访谈|采访|讲座|课程|录音)(?:里|中)?(?:提到|确认|说|讲到|谈到|表示|指出|强调)/;
/** The text after a bold label: 「**小时候不理解**：对话里确认……」 → 「对话里确认……」. */
const afterLabel = (text: string) => text.replace(/^\s*\*\*[^*]+\*\*\s*[：:]?\s*/, "");
/** Topic tags at the end of a title (`#成长 #教育`, `#话题#`), which say nothing of the content. */
const TRAILING_TAGS = /(?:\s*#[^#\s]+#?)+\s*$/u;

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
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared++;
  return shared / (a.size + b.size - shared);
}

/** Pairs of passages whose character bigrams overlap by 0.6 or more (Jaccard), in reading order. */
function repeatedPairs(items: readonly string[]): { a: string; b: string; similarity: number }[] {
  const grams = items.map((text) => ({ text, grams: bigrams(text) }));
  return grams.flatMap((a, i) =>
    grams.slice(i + 1).flatMap((b) => {
      const similarity = jaccard(a.grams, b.grams);
      return similarity >= 0.6 ? [{ a: a.text, b: b.text, similarity }] : [];
    }),
  );
}

const snippet = (text: string) => {
  const chars = Array.from(text.replace(ANY_STAMP, "").replace(/\*/g, "").trim());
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
 * Where the notes stray from the plan, each with what was measured — empty when they fit. These
 * notes are still usable, so they are revised rather than written again.
 *
 * Nothing here caps a single sentence: per-item caps of 12, 35 and 50 characters chopped sentences
 * into fragments the user found unpleasant to read. Length is judged on the whole, and only well
 * past the plan; the section count likewise. What is capped is a paragraph outside the 概览: the
 * first real run wrote every section as one long paragraph retelling the speaker in order, and the
 * fix is to split it into bold-led points, not to shorten its sentences.
 */
export function notesShapeProblems(markdown: string, plan: NotesPlan, title: string): string[] {
  const problems: string[] = [];
  const lines = markdown.split("\n");
  const sections = sectionHeadings(lines);

  const length = notesLength(markdown);
  if (length > plan.length.max * 1.3) {
    const target = `${plan.length.min}~${plan.length.max}`;
    problems.push(`写了约 ${Math.round(length)} 字，目标 ${target} 字`);
  }
  if (sections.length > plan.sections.max + 1) {
    const target = `${plan.sections.min}~${plan.sections.max}`;
    problems.push(`分了 ${sections.length} 节，目标 ${target} 节`);
  }
  const h3 = lines.filter((line) => H3.test(line)).length;
  if (h3 > 0) problems.push(`用了 ${h3} 个 ### 标题，只用 ## 分节`);

  // A time on every line wraps onto a line of its own in the narrow column; on the section
  // headings it is where the reader looks for it. A couple in a short note are let through.
  const unstamped = sections.filter((line) => linkStamps(line).length === 0);
  const [bare] = unstamped;
  if (bare !== undefined) {
    const example = snippet(bare.replace(/^##\s+/, ""));
    problems.push(`有 ${unstamped.length} 节标题没有时间（如「${example}」）`);
  }
  const inBody = lines.filter((line) => !H2.test(line)).flatMap((line) => linkStamps(line));
  if (inBody.length >= 3 && inBody.length > sections.length) {
    problems.push(`正文里写了 ${inBody.length} 个时间，时间只写在小节标题上`);
  }

  // The 概览 is the paragraph under the notes title (or, in notes without one, a first ## 概览).
  const { text: overview, heading: overviewHeading, from, to } = overviewOf(lines);
  const overviewUnits = notesLength(overview);
  if (overviewUnits > 150) {
    problems.push(`概览写了约 ${Math.round(overviewUnits)} 字，应为 2~3 句、不超过 120 字`);
  }
  const opener = OVERVIEW_OPENERS.exec(overview.replace(/^[*_\s]+/, ""))?.[1];
  if (opener) problems.push(`概览以「${opener}」开头，应直接说内容`);
  if (linkStamps(overviewHeading + overview).length > 0) problems.push("概览带了时间");
  const echo = jaccard(bigrams(overview), bigrams(title.replace(TRAILING_TAGS, "")));
  if (echo >= 0.5) problems.push(`概览只是复述标题（相似度 ${echo.toFixed(2)}）`);

  const body = [...lines.slice(0, from), ...lines.slice(to)];
  const long = passages(body).filter(({ text, item }) => !item && notesLength(text) > 120);
  const [longest] = long;
  if (longest !== undefined) {
    problems.push(
      `有 ${long.length} 段话超过 120 字（如「${snippet(longest.text)}」），一节里有几件事就拆成条目`,
    );
  }

  // One topic to a section: the third real run put three topics and 8 points under one heading.
  const crowded = sectionItems(lines).filter(({ items }) => items > 5);
  const [busiest] = crowded;
  if (busiest !== undefined) {
    const example = `如「${snippet(busiest.heading.replace(/^##\s+/, ""))}」写了 ${busiest.items} 条`;
    problems.push(`有 ${crowded.length} 节超过 5 条（${example}），一节只讲一个话题，按话题拆开`);
  }

  const read = passages(lines).map(({ text }) => text);
  const retelling = read.flatMap((text) => {
    const plain = text.replace(ANY_STAMP, "");
    const word =
      RETELLING_OPENERS.exec(plain.replace(/^[*_\s]+/, ""))?.[1] ??
      RETELLING_OPENERS.exec(afterLabel(plain))?.[1] ??
      RECORDING_TELLS.exec(plain)?.[0];
    return word === undefined ? [] : [word];
  });
  if (retelling.length > 1) {
    problems.push(`有 ${retelling.length} 处转述（如「${retelling[0]}」），应直接写内容`);
  }

  // The same event told twice — once as a key point, again in the story — was what made the
  // previous format tiring; paragraphs count as much as list items.
  const repeats = repeatedPairs(read);
  const [first] = repeats;
  if (first) {
    const example = `如「${snippet(first.a)}」和「${snippet(first.b)}」`;
    const similarity = first.similarity.toFixed(2);
    problems.push(`有 ${repeats.length} 对条目意思重复（${example}，相似度 ${similarity}）`);
  }

  for (const { rows, columns } of tables(lines)) {
    if (rows < 3) problems.push(`表格只有 ${rows} 行数据，不到 3 行应改用列表`);
    if (columns > 4) problems.push(`表格有 ${columns} 列，最多 4 列`);
  }
  return problems;
}
