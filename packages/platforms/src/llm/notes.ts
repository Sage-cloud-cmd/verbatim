import type { SegmentInput } from "@verbatim/contract";
import type { Credentials, NotesInput, Progress } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { providerFailure } from "../failures";
import { runPool } from "../pool";
import { openAiBase, providerLabel } from "../providers/endpoints";
import { type ChatContext, type ChatMessage, chatForNotes } from "./chat";
import {
  notesLength,
  notesQualityProblem,
  notesShapeProblems,
  notesTimestamps,
} from "./notes-gate";
import { type NotesPlan, notesPlan } from "./notes-plan";

export {
  notesLength,
  notesQualityProblem,
  notesShapeProblems,
  notesTimestamps,
} from "./notes-gate";
export { type NotesPlan, notesPlan, textUnits } from "./notes-plan";

/** A transcript up to this long (rendered) is written up in one request. */
const DIRECT_MAX_CHARS = 18_000;
/** Longer ones are condensed chunk by chunk first; a chunk holds at most this much. */
const CHUNK_MAX_CHARS = 10_000;
const CHUNK_MAX_SEGMENTS = 160;

// 「每条只写一个」时间点必须写死：不写死时模型会把一条结论的全部证据并排列出（如 [00:00][00:18]），
// 读者不知道该点哪个。「不用『他提到』开头」「同一个意思只出现一次」也必须写死：不写时模型按时间
// 顺序把访谈复述一遍。示例只演示格式，题材故意和任何真实输入无关，免得模型照抄内容。
const NOTES_SYSTEM = [
  "你是视频笔记编辑。读者在网页右栏扫一眼笔记，就要知道视频的结论、决定值不值得看，并能点时间戳跳回原片。",
  "笔记是结论和索引，不是视频的改写版：过程、铺垫和细节留在转录里，读者需要时自己点进去看。",
  "",
  "写法：",
  "- 先写结论再写依据。每条开头两三个字就要有信息，不用「他提到」「主持人问」「首先」「本视频」开头。",
  "- 同一个意思全文只出现一次；章节不重复「要点」里已经写过的话。",
  "- 数字、人名、产品名、术语照抄转录；转录没讲的不写，不用常识补全。",
  "- 教程类把「要点」写成按操作顺序编号的步骤；访谈类如果有保留意见或反例，要写进去。",
  "- 只有三个以上对象在同样两个以上维度上比较时才用表格，最多 4 列；其余一律用要点。",
  "- 时间写成 [mm:ss] 或 [h:mm:ss]，必须是转录里出现过的时间，取这条内容开始的那一行；每条只写一个。",
  "- 用中文写（转录是外语也用中文），术语保留原文。",
  "",
  "<example>",
  "（格式示例，内容与本视频无关：一段 6 分钟的面包店店主访谈）",
  "## 一句话总结",
  "社区面包店改成预订制后报废率降到 5%，代价是流失路过的散客。",
  "",
  "## 要点",
  "- 预订制上线后，每日报废从三成降到 5% [01:12]",
  "- 散客流失约四成，店主认为划算 [02:05]",
  "- 只做 6 款面包，换季才调整菜单 [03:40]",
  "- 微信群接单，前一晚 9 点截止 [04:58]",
  "",
  "## 原话",
  "- 「卖不掉的面包才是最贵的成本」[05:31]",
  "</example>",
].join("\n");

const CHUNK_SYSTEM =
  "你是视频内容分析员。请把这一段原始转录压缩成供总编辑使用的证据提纲。" +
  "提炼观点、论据、方法、例子、转折和结论，不要逐句改写，不要补充原文之外的信息。";

/** The shape the notes must take, with this plan's numbers filled in. */
function formatBlock(plan: NotesPlan): string {
  const { points, chapters, quotes } = plan;
  const lines = [
    "按下面的格式输出，不要加其他小节，不要写开场白或结尾总结：",
    "",
    "## 一句话总结",
    "一句话，不超过 40 字，直接说核心结论，不带时间戳。",
    "",
    "## 要点",
    `- ${points.min}~${points.max} 条，按重要性排，每条一句、不超过 30 字，句末一个时间戳；` +
      "教程类写成按操作顺序编号的步骤。",
  ];
  if (chapters !== null) {
    lines.push(
      "",
      "## 章节",
      "### [起点时间] 章节标题（不超过 16 字）",
      `- 每章 1~${chapters.per} 条，只写这一段独有的信息，每条不超过 30 字，句末一个时间戳。`,
      `（共 ${chapters.min}~${chapters.max} 章，按时间顺序，覆盖开头、中段和结尾；` +
        "讲者自己分了段就沿用讲者的结构）",
    );
  }
  if (quotes > 0) {
    lines.push(
      "",
      "## 原话",
      `- 「转录原文，不超过 40 字」[时间]，最多 ${quotes} 条，只收最能代表观点的话；` +
        "只用于访谈、对谈和演讲，其他视频省略这一节。",
    );
  }
  return lines.join("\n");
}

const budgetLine = (plan: NotesPlan) =>
  `全文至多 ${plan.budget} 字（时间戳和 Markdown 符号不算）。宁可少写，不要凑数。`;

/** "5 分 35 秒", "45 分钟", "1 小时 2 分 5 秒". */
function spokenDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  if (h === 0 && m === 0) return `${s} 秒`;
  const head = h > 0 ? `${h} 小时 ${m} 分` : `${m} 分`;
  return s > 0 ? `${head} ${s} 秒` : `${head}钟`;
}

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

/** The write-up request: title, duration, the transcript (or chunk outlines), then the format. */
function writeUpPrompt(title: string, plan: NotesPlan, evidence: string): string {
  return [
    `标题：${title}`,
    `时长：${spokenDuration(plan.durationMs)}`,
    `<transcript>\n${evidence}\n</transcript>`,
    "",
    formatBlock(plan),
    "",
    budgetLine(plan),
  ].join("\n");
}

/** Asks for the notes to be shortened: only the notes and what was measured, no transcript. */
function compressPrompt(markdown: string, plan: NotesPlan, problems: readonly string[]): string {
  return [
    `<notes>\n${markdown}\n</notes>`,
    "",
    "上面这版笔记超出了下面的格式限制，实测：",
    ...problems.map((problem) => `- ${problem}`),
    "",
    "请在这版的基础上压缩改写：保留每条的时间戳、数字和专名；合并意思相同的条目，删掉铺垫和过程，" +
      "压到上限以内。只输出改好的笔记，不要解释。",
    "",
    formatBlock(plan),
    "",
    budgetLine(plan),
  ].join("\n");
}

export type NotesContext = ChatContext & { concurrency: number };

/**
 * AI notes from a transcript. Short transcripts go in whole; long ones are condensed chunk by
 * chunk (2 at a time, one at a time after a 429/5xx) and the outlines are written up together.
 * Notes that fail the quality gate are retried once with the problem named, then rejected. Notes
 * that pass but overrun the plan are sent back once to be compressed — the notes alone, with the
 * measured overruns — and the result replaces them only if it still passes the gate and fits
 * better; a compression that fails (network, 5xx, empty answer) keeps them too. At most three
 * requests for the write-up; models cannot count their own output, so the length is measured here
 * rather than left to the prompt or `max_tokens`.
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
    const plan = notesPlan(clean);
    let evidence = renderTranscript(clean);
    if (evidence.length > DIRECT_MAX_CHARS) {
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
      evidence = `转录较长，以下是逐段证据提纲（时间戳均来自原始转录）：\n\n${outlines
        .map((outline, i) => `### 第 ${i + 1} 段证据\n${outline}`)
        .join("\n\n")}`;
    }
    const user = writeUpPrompt(input.title, plan, evidence);
    const request = (content: string): ChatMessage[] => [
      { role: "system", content: NOTES_SYSTEM },
      { role: "user", content },
    ];

    let markdown = await ask(request(user), signal);
    let problem = notesQualityProblem(markdown, clean);
    if (problem !== null) {
      const retry =
        `\n\n上次结果不合格（${problem}）。` +
        "请重新生成完整笔记，必须综合提炼而不是逐句复述，并严格满足全部输出要求。";
      markdown = await ask(request(user + retry), signal);
      problem = notesQualityProblem(markdown, clean);
    }
    if (problem !== null) throw new JobFailure("llm_failed", `AI 返回的笔记质量未达标：${problem}`);

    const overruns = notesShapeProblems(markdown, plan);
    if (overruns.length > 0) {
      // These notes already passed the gate: a failed compression keeps them rather than failing
      // the job. Only a cancelled job stops here.
      const shorter = await ask(request(compressPrompt(markdown, plan, overruns)), signal).catch(
        (error: unknown) => {
          if (signal.aborted) throw error;
          return null;
        },
      );
      if (shorter !== null) {
        const left = notesShapeProblems(shorter, plan);
        const better =
          left.length < overruns.length ||
          (left.length === overruns.length && notesLength(shorter) < notesLength(markdown));
        if (better && notesQualityProblem(shorter, clean) === null) markdown = shorter;
      }
    }
    onProgress(100);
    return { markdown, model: credentials.model };
  } catch (error) {
    throw providerFailure("llm", providerLabel(credentials), error);
  }
}
