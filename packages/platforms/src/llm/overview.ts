import type { Credentials, SeriesOverviewInput } from "@verbatim/core";
import { JobFailure, splitHashtags } from "@verbatim/core";
import { providerFailure } from "../failures";
import { openAiBase, providerLabel } from "../providers/endpoints";
import { type ChatContext, type ChatMessage, notesChat } from "./chat";

// 整套概览：合集页最上面的一段，从各节的笔记（不是原文）写出来。只有一个骨架：
//
//   <2~3 句、不超过 150 字的整套概述：这套课讲什么、从哪里讲到哪里>
//
//   ## 各节要点
//   - **<节名>**：<一句话，不超过 40 字>
//
// 「各节要点」是无序列表：没有笔记的节不进来，编号会断档（4 后面直接 6），网页的 Markdown 渲染又会把
// 有序列表重新编号，显示就错位了；节名本身通常带「第几节」，网页左侧目录也有编号。
// 模型那边按「节号. **节名**：…」写（节号是它在合集里的位置），代码按节号对上每一行，再用传入的节名
// （去掉末尾话题标签）重排成上面的无序列表：节名、顺序、每节一行都由代码保证，不靠模型照抄。
// 漏了的节按节号找出来，只让模型补一次；补完还缺的，那一行只写节名，不替它编内容。
//
// 规则来自笔记的教训（HANDOFF 第 7 条）：照抄原句、加原文没有的动机和判断都被用户否过，所以写死「只根据
// 笔记」「不照搬笔记的句子」「不加判断、动机、评价」，并点名「本课程」「非常实用」这类空话。
//
// 输入压缩：一套课可能上百节、每节笔记上千字。各节的笔记（去掉小节标题上的时间）合起来不超过
// INPUT_MAX_CHARS 就原样给；超过时每节分到同一个上限（`partCap`，短的用不完的让给长的），超出上限的节
// 依次退到：笔记标题 + 导语 + 每个小节标题和它的第一行 → 笔记标题 + 导语（最多 150 字）+ 小节标题串成
// 一行 → 再硬截到上限。每节至少留 PART_MIN_CHARS，所以每一节的节号、节名和开头总在；节数多到
// 节数 × PART_MIN_CHARS 超过总上限时（约 330 节以上），总长才会超过 INPUT_MAX_CHARS。

/** All parts' notes together, as sent, at most this long (about 45 minutes of transcript's worth). */
export const INPUT_MAX_CHARS = 40_000;
/** However many parts there are, each keeps at least this much of its notes. */
export const PART_MIN_CHARS = 120;
/** In the briefest form of a part's notes, the lead is cut to this. */
const BRIEF_LEAD_CHARS = 150;
/** The first line under a section heading, in the outline form, is cut to this. */
const FIRST_LINE_CHARS = 80;

const SYSTEM = [
  "你是课程编辑。读者打开一套课（几节到上百节视频）的合集页，最上面先读这段整套概览：" +
    "十秒内知道这套课讲什么、从哪里讲到哪里，再扫一眼各节要点，决定从哪一节读起。" +
    "给你的是各节已经写好的笔记；节数多时，每节只有笔记的标题、导语和小节标题。",
  "",
  "写法：",
  "- 只根据给你的笔记写：笔记里没有的不写，不用常识补全；不给课程和讲者加笔记里没有的判断、动机和评价" +
    "（不写「非常实用」「深入浅出」「循序渐进」「干货满满」「讲者用心」这类话）。",
  "- 不照搬笔记里的句子：除了数字、人名、产品名、命令和术语，都用自己的话概括。",
  "- 直接写内容：不用「本课程」「这套课程」「本合集」「该系列」开头，" +
    "不写「首先」「总之」「综上」「带你」「让你轻松掌握」这类空话。",
  "- 概述 2~3 句、不超过 150 字：这套课讲什么，从哪里讲到哪里（开头讲什么、中间怎么展开、最后落到哪里）；" +
    "不逐节复述，不带时间，不重复合集标题。",
  "- 各节要点每节一行、一句话、不超过 40 字，说这一节讲了什么、得出了什么；" +
    "每一节都要写，一节都不能少，也不要合并；行首写给你的节号，节名照抄给你的节名。",
  "- 用中文写（笔记是外语也用中文），术语保留原文。",
  "",
  "<example>",
  "（格式示例，内容与本合集无关：一套 4 节的家庭收纳课，节号 1、2、3、5，第 4 节还没有笔记）",
  "从清点物品讲到日常维持：先按使用频率把东西分成三类、处理掉不用的，再分别讲衣柜和厨房怎么放，" +
    "最后讲每周花十分钟归位，让收好的状态保持下去。",
  "",
  "## 各节要点",
  "1. **第1节 先清点再收纳**：按常用、偶尔用、不用分三类，不用的捐掉或卖掉。",
  "2. **第2节 衣柜**：当季衣服挂中间，换季衣物装箱放高处。",
  "3. **第3节 厨房**：台面只留每天用的，调料按做菜顺序排。",
  "5. **第5节 每周十分钟**：固定一天把放错位置的东西归位。",
  "</example>",
].join("\n");

const LIST_HEADING = "## 各节要点";

type Part = { index: number; title: string; notes: string };

/** A title without its trailing hashtags, whitespace collapsed. */
function partName(title: string): string {
  return splitHashtags(title.replace(/\s+/g, " ")).text.trim();
}

/** `[01:35 ~ 02:50]` and `[01:35]` taken out: the overview never jumps into a part. */
const TIME_MARK = /\s*\[\d{1,2}(?::\d{2}){1,2}(?:\s*[~～\-–—]\s*\d{1,2}(?::\d{2}){1,2})?\]/g;

/** The first `max` characters, never ending on half an emoji, with `…` when something was cut. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** A part's notes in three forms, longest first: as written, an outline, a brief. */
function notesForms(notes: string): [string, string, string] {
  const lines = notes
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(TIME_MARK, "").trimEnd());
  const full = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const title = lines.find((line) => /^#\s/.test(line))?.trim() ?? "";
  const firstSection = lines.findIndex((line) => /^##\s/.test(line));
  const leadLines = (firstSection < 0 ? lines : lines.slice(0, firstSection)).filter(
    (line) => line.trim() !== "" && !/^#\s/.test(line),
  );
  const lead = leadLines.map((line) => line.trim()).join(" ");
  const sections: { heading: string; first: string }[] = [];
  for (const [i, line] of lines.entries()) {
    const heading = /^##\s+(.+)$/.exec(line)?.[1]?.trim();
    if (!heading || heading === "总结") continue;
    const next = lines
      .slice(i + 1)
      .find((l) => l.trim() !== "" && !/^#/.test(l))
      ?.trim();
    const first = next && !/^##/.test(next) ? next.replace(/^([-*]|\d+\.)\s+/, "") : "";
    sections.push({ heading, first });
  }
  const outline = [
    title,
    lead,
    ...sections.map(({ heading, first }) =>
      first === "" ? `## ${heading}` : `## ${heading}\n${cut(first, FIRST_LINE_CHARS)}`,
    ),
  ]
    .filter((line) => line !== "")
    .join("\n");
  const brief = [
    title,
    cut(lead, BRIEF_LEAD_CHARS),
    sections.length > 0 ? `小节：${sections.map((s) => s.heading).join("；")}` : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
  return [full, outline, brief];
}

/**
 * The most each part's notes may take: the largest share that keeps them all within
 * `INPUT_MAX_CHARS` (shorter ones keep what they do not use for the others), never below
 * `PART_MIN_CHARS`.
 */
export function partCap(lengths: readonly number[], budget = INPUT_MAX_CHARS): number {
  const total = (cap: number) => lengths.reduce((sum, n) => sum + Math.min(n, cap), 0);
  let low = PART_MIN_CHARS;
  let high = Math.max(PART_MIN_CHARS, ...lengths);
  if (total(high) <= budget) return high;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (total(mid) <= budget) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Each part's notes as sent: whole when they all fit, else the longest form within `partCap`. */
export function condensedParts(parts: readonly Part[]): { parts: Part[]; condensed: boolean } {
  const forms = parts.map((part) => notesForms(part.notes));
  const cap = partCap(forms.map(([full]) => full.length));
  let condensed = false;
  const out = parts.map((part, i) => {
    const [full, outline, brief] = forms[i] ?? ["", "", ""];
    if (full.length <= cap) return { ...part, notes: full };
    condensed = true;
    const fits = [outline, brief].find((form) => form.length <= cap);
    return { ...part, notes: fits ?? cut(brief, cap) };
  });
  return { parts: out, condensed };
}

/** `1~12、14、16~20`: part numbers, runs shortened. */
function numberRuns(indices: readonly number[]): string {
  const runs: string[] = [];
  let start = indices[0];
  for (let i = 0; i < indices.length; i++) {
    const n = indices[i] as number;
    const next = indices[i + 1];
    if (next === n + 1) continue;
    runs.push(start === n ? `${n}` : `${start}~${n}`);
    start = next;
  }
  return runs.join("、");
}

function partsBlock(parts: readonly Part[]): string {
  return parts
    .map(
      (part) => `<part>\n节号：${part.index}\n节名：${part.title}\n笔记：\n${part.notes}\n</part>`,
    )
    .join("\n");
}

/** The request for the whole overview. */
export function overviewPrompt(title: string, parts: readonly Part[], condensed: boolean): string {
  const indices = parts.map((part) => part.index);
  return [
    `合集：${partName(title)}`,
    `下面是其中 ${parts.length} 节的笔记（节号是它在合集里的位置；缺的节号还没有笔记，不要写）。` +
      (condensed ? "节数较多，每节只给了笔记的标题、导语和小节标题。" : ""),
    `<parts>\n${partsBlock(parts)}\n</parts>`,
    "",
    "按下面的结构输出，不要写标题、开场白和结尾的套话：",
    "",
    "（概述：2~3 句，不超过 150 字）",
    "",
    LIST_HEADING,
    "节号. **节名**：一句话，不超过 40 字",
    `（共 ${parts.length} 行，节号依次是 ${numberRuns(indices)}：每节一行，按节号顺序，` +
      "行首写节号，节名照抄上面给的。）",
  ].join("\n");
}

/** The request for the lines left out the first time: those parts only. */
export function patchPrompt(title: string, parts: readonly Part[]): string {
  return [
    `合集：${partName(title)}`,
    "这套课的整套概览里，「各节要点」漏掉了下面这几节。请给每节补一行，只输出这几行，不要输出别的：",
    `<parts>\n${partsBlock(parts)}\n</parts>`,
    "",
    "节号. **节名**：一句话，不超过 40 字",
    `（共 ${parts.length} 行，节号依次是 ${numberRuns(parts.map((p) => p.index))}。）`,
  ].join("\n");
}

/** The answer without a fence around all of it. */
function unfenced(answer: string): string {
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(answer.trim());
  return (fenced?.[1] ?? answer).trim();
}

/** `3. **节名**：一句话` (or `- 3. …`, `3、…`): the part number and the sentence after the name. */
const LINE = /^\s*(?:[-*]\s+)?(?:第\s*)?(\d+)\s*(?:节)?\s*[.、:：)）]\s*(.*)$/;

/** The sentence of each numbered line, by part number; the first line given for a number wins. */
function linesByIndex(text: string): Map<number, string> {
  const found = new Map<number, string>();
  for (const raw of text.split("\n")) {
    const match = LINE.exec(raw);
    if (!match) continue;
    const index = Number(match[1]);
    let rest = (match[2] ?? "").trim();
    // The name the model wrote is dropped: the list is rebuilt with the name given.
    const named = /^\*\*(.+?)\*\*\s*[：:]?\s*(.*)$/.exec(rest);
    if (named) rest = (named[2] ?? "").trim();
    if (rest !== "" && !found.has(index)) found.set(index, rest);
  }
  return found;
}

/** The summary above the list: what comes before it, a title line the model added left out. */
function summaryOf(text: string): string {
  const at = text.indexOf(LIST_HEADING);
  const head = at < 0 ? (text.split(/\n\s*\n/)[0] ?? "") : text.slice(0, at);
  return head
    .split("\n")
    .filter((line) => !/^#{1,6}\s/.test(line) && !LINE.test(line))
    .join("\n")
    .trim();
}

/**
 * The overview of a whole series from its parts' notes (see the comment at the top of this file
 * for the shape and for how long inputs are condensed). One request, and one more only for the
 * parts it left out; a first answer with no summary or no lines at all is asked for again once,
 * then fails. Failures are classified like the notes'.
 */
export async function writeSeriesOverview(
  ctx: ChatContext,
  input: SeriesOverviewInput,
  credentials: Credentials,
  signal: AbortSignal,
): Promise<{ markdown: string; model: string }> {
  const given: Part[] = [...input.parts]
    .filter((part) => part.notes.trim() !== "")
    .sort((a, b) => a.index - b.index)
    .filter((part, i, all) => i === 0 || all[i - 1]?.index !== part.index)
    .map((part) => ({ ...part, title: partName(part.title) || `第 ${part.index} 节` }));
  if (given.length === 0) throw new JobFailure("llm_failed", "合集里还没有笔记，写不了整套概览");
  const chat = notesChat(ctx, openAiBase(credentials, "llm"), credentials);
  const ask = (content: string) => {
    const messages: ChatMessage[] = [
      { role: "system", content: SYSTEM },
      { role: "user", content },
    ];
    return chat(messages, signal).then(unfenced);
  };
  try {
    const { parts, condensed } = condensedParts(given);
    const prompt = overviewPrompt(input.title, parts, condensed);
    let answer = await ask(prompt);
    const wanted = new Set(given.map((part) => part.index));
    const usable = (text: string) =>
      summaryOf(text) !== "" && [...linesByIndex(text).keys()].some((i) => wanted.has(i));
    if (!usable(answer)) {
      answer = await ask(
        `${prompt}\n\n上次的输出不合格：要先写概述，再写「${LIST_HEADING}」，每节一行。请按结构重新输出。`,
      );
      if (!usable(answer)) {
        throw new JobFailure("llm_failed", "AI 返回的整套概览格式不对：没有概述或各节要点");
      }
    }
    const summary = summaryOf(answer);
    const lines = linesByIndex(answer);
    const missing = parts.filter((part) => !lines.has(part.index));
    if (missing.length > 0) {
      // Only once: past that, a part keeps its name alone rather than words nobody wrote.
      const patch = await ask(patchPrompt(input.title, missing)).catch((error: unknown) => {
        if (signal.aborted) throw error;
        return "";
      });
      for (const [index, line] of linesByIndex(patch)) {
        if (wanted.has(index) && !lines.has(index)) lines.set(index, line);
      }
    }
    const list = given.map((part) => {
      const line = lines.get(part.index);
      return line ? `- **${part.title}**：${line}` : `- **${part.title}**`;
    });
    return {
      markdown: `${summary}\n\n${LIST_HEADING}\n${list.join("\n")}`,
      model: credentials.model,
    };
  } catch (error) {
    throw providerFailure("llm", providerLabel(credentials), error);
  }
}
