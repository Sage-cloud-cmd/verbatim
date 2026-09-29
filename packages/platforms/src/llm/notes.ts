import type { SegmentInput } from "@verbatim/contract";
import type { Credentials, NotesInput, Progress } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { providerFailure } from "../failures";
import { runPool } from "../pool";
import { openAiBase, providerLabel } from "../providers/endpoints";
import { type ChatContext, type ChatMessage, chatForNotes } from "./chat";

/** A transcript up to this long (rendered) is written up in one request. */
const DIRECT_MAX_CHARS = 18_000;
/** Longer ones are condensed chunk by chunk first; a chunk holds at most this much. */
const CHUNK_MAX_CHARS = 10_000;
const CHUNK_MAX_SEGMENTS = 160;

const NOTES_SYSTEM =
  "你是资深的内容编辑，把视频转录整理成一份别人看了就不必再看视频的结构化笔记。" +
  "信息密度要高：能用表格就不用段落，能给结论就不含糊。只依据给定转录，不得补充转录之外的事实。";

// 规则来自旧版 content.py 的 _NOTES_RULES。第 5 条「只标一个」必须写死：
// 不写死时模型会把一条结论的全部证据并排列出（如 [00:00][00:18]），读者不知道该点哪个。
const NOTES_RULES = [
  "输出要求（务必遵守）：",
  "1. 用多级 Markdown 标题组织（## 主干、### 分支），不要写成一层要点罗列。",
  "2. 开头先写一段 3~5 句的「## 内容总结」，说清这个视频到底讲了什么、结论是什么。",
  "3. **凡是出现并列比较的内容（多个方案/工具/框架/维度/优缺点），必须输出 Markdown 表格**，" +
    "表头用比较维度，不要用长段落描述对比关系。",
  "4. 必须覆盖全片：结尾部分的内容同样要写进来，不能只详写开头。",
  "5. 每条要点或结论**只标一个**时间点，写在句末的方括号里（[mm:ss] 或 [h:mm:ss]），" +
    "取这条内容在视频里**开始**的那一刻；不要在同一处并排列出多个时间点。" +
    "一条内容跨了好几处时，拆成多条，各自标各自的起点。时间必须取自给定转录，不得编造。",
  "6. 只用转录里出现过的信息；转录没讲的，写「转录中未提及」，绝不脑补。",
  "7. 用中文书写（转录为外语时也用中文归纳），术语保留原文。",
].join("\n");

const CHUNK_SYSTEM =
  "你是视频内容分析员。请把这一段原始转录压缩成供总编辑使用的证据提纲。" +
  "提炼观点、论据、方法、例子、转折和结论，不要逐句改写，不要补充原文之外的信息。";

/** Transcript lines for the model: whitespace collapsed, empty lines dropped, in time order. */
export function cleanSegments(segments: readonly SegmentInput[]): SegmentInput[] {
  return segments
    .map((s) => ({ ...s, text: s.text.replace(/\s+/g, " ").trim() }))
    .filter((s) => s.text !== "")
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

function hhmmss(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

export function renderTranscript(segments: readonly SegmentInput[]): string {
  return segments.map((s) => `[${hhmmss(s.startMs)}] ${s.text}`).join("\n");
}

function transcriptChunks(clean: readonly SegmentInput[]): SegmentInput[][] {
  const chunks: SegmentInput[][] = [];
  let current: SegmentInput[] = [];
  let chars = 0;
  for (const segment of clean) {
    const lineChars = segment.text.length + 14;
    if (
      current.length >= CHUNK_MAX_SEGMENTS ||
      (current.length > 0 && chars + lineChars > CHUNK_MAX_CHARS)
    ) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(segment);
    chars += lineChars;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Every `[m:ss]`, `mm:ss` or `h:mm:ss` time in the text, in seconds. */
export function notesTimestamps(markdown: string): number[] {
  return [...markdown.matchAll(/\[?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\]?/g)].map(
    ([, h, m, s]) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s),
  );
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
 * Why these notes must not be saved, or null when they pass: too short, no structure, no summary,
 * a copy of the transcript, too few timestamps for the length, or only the first part covered.
 */
export function notesQualityProblem(
  markdown: string,
  clean: readonly SegmentInput[],
): string | null {
  if (markdown.trim().length < 180) return "内容过短";
  if ((markdown.match(/^##\s+\S/gm) ?? []).length < 2) return "缺少多级主题结构";
  if (!/^##\s+.*(?:总结|概览|概要)/m.test(markdown)) return "缺少内容总结";
  if (looksLikeTranscriptCopy(markdown, clean)) return "逐字复述转录过多，缺少综合提炼";
  const stamps = notesTimestamps(markdown);
  const needed = clean.length < 8 ? 1 : clean.length < 40 ? 2 : 3;
  if (stamps.length < needed) return "缺少可追溯时间戳";
  const endSeconds = Math.floor((clean.at(-1)?.endMs ?? 0) / 1000);
  if (endSeconds >= 180 && Math.max(0, ...stamps) < Math.floor(endSeconds * 0.65)) {
    return "没有覆盖视频后半段";
  }
  return null;
}

type Ask = (messages: ChatMessage[], signal: AbortSignal) => Promise<string>;

/** 6–12 timestamped points for one stretch of a long transcript; one retry when too thin. */
async function chunkEvidence(
  ask: Ask,
  title: string,
  chunk: readonly SegmentInput[],
  index: number,
  total: number,
  signal: AbortSignal,
): Promise<string> {
  const first = chunk[0];
  const last = chunk.at(-1);
  const user =
    `视频标题：${title}\n这是第 ${index}/${total} 段，时间范围 ` +
    `${hhmmss(first?.startMs ?? 0)}–${hhmmss(last?.endMs ?? 0)}。\n` +
    "请输出 6~12 条高信息密度要点；每条都保留原始时间戳 [HH:MM:SS]，并覆盖本段开头与结尾。\n" +
    `原始转录：\n${renderTranscript(chunk)}`;
  const required = chunk.length === 1 ? 1 : 2;
  const thin = (content: string) =>
    content.length < 100 || notesTimestamps(content).length < required;
  const messages = (extra: string): ChatMessage[] => [
    { role: "system", content: CHUNK_SYSTEM },
    { role: "user", content: user + extra },
  ];
  let content = await ask(messages(""), signal);
  if (thin(content)) {
    const hint =
      "\n\n上次结果信息不足。请重新提炼，禁止逐句复述，并确保至少两条带原始时间戳的证据。";
    content = await ask(messages(hint), signal);
  }
  if (thin(content))
    throw new JobFailure("llm_failed", `AI 未能有效提炼第 ${index}/${total} 段转录`);
  return content;
}

export type NotesContext = ChatContext & { concurrency: number };

/**
 * AI notes from a transcript. Short transcripts go in whole; long ones are condensed chunk by
 * chunk (2 at a time, one at a time after a 429/5xx) and the outlines are written up together.
 * Notes that fail the quality gate are retried once with the problem named, then rejected.
 */
export async function writeNotes(
  ctx: NotesContext,
  input: NotesInput,
  credentials: Credentials,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<{ markdown: string; model: string }> {
  const base = openAiBase(credentials, "llm");
  const clean = cleanSegments(input.segments);
  if (clean.length === 0) throw new JobFailure("llm_failed", "转录为空，无法生成笔记");
  let limit = ctx.concurrency;
  const ask: Ask = (messages, askSignal) =>
    chatForNotes(ctx, base, credentials, messages, askSignal, () => {
      limit = 1;
    });
  try {
    onProgress(0);
    const transcript = renderTranscript(clean);
    let evidence = `原始转录：\n${transcript}`;
    if (transcript.length > DIRECT_MAX_CHARS) {
      const chunks = transcriptChunks(clean);
      let done = 0;
      const outlines = await runPool(
        chunks,
        () => limit,
        signal,
        async (chunk, index, poolSignal) => {
          const outline = await chunkEvidence(
            ask,
            input.title,
            chunk,
            index + 1,
            chunks.length,
            poolSignal,
          );
          done++;
          onProgress(Math.floor((done * 100) / (chunks.length + 1)));
          return outline;
        },
      );
      evidence = `逐段证据提纲（时间戳均来自原始转录）：\n\n${outlines
        .map((outline, i) => `### 第 ${i + 1} 段证据\n${outline}`)
        .join("\n\n")}`;
    }
    const user = `标题：${input.title}\n${evidence}\n\n${NOTES_RULES}`;
    const messages = (extra: string): ChatMessage[] => [
      { role: "system", content: NOTES_SYSTEM },
      { role: "user", content: user + extra },
    ];
    let markdown = await ask(messages(""), signal);
    let problem = notesQualityProblem(markdown, clean);
    if (problem !== null) {
      const retry =
        `\n\n上次结果不合格（${problem}）。` +
        "请重新生成完整笔记，必须综合提炼而不是逐句复述，并严格满足全部输出要求。";
      markdown = await ask(messages(retry), signal);
      problem = notesQualityProblem(markdown, clean);
    }
    if (problem !== null) throw new JobFailure("llm_failed", `AI 返回的笔记质量未达标：${problem}`);
    onProgress(100);
    return { markdown, model: credentials.model };
  } catch (error) {
    throw providerFailure("llm", providerLabel(credentials), error);
  }
}
