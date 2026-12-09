import type { SegmentInput } from "@verbatim/contract";
import type { Credentials, NotesInput, Progress } from "@verbatim/core";
import { JobFailure, speakerLabel } from "@verbatim/core";
import { HttpFailure, providerFailure } from "../failures";
import { runPool } from "../pool";
import { openAiBase, providerLabel } from "../providers/endpoints";
import { Tally } from "../usage";
import { type ChatContext, type ChatMessage, notesChat, type SoFar } from "./chat";
import {
  notesLength,
  notesOnly,
  notesQualityProblem,
  notesShapeProblems,
  notesTimestamps,
  withContiguousRanges,
  withShortTimes,
} from "./notes-gate";
import { type NotesPlan, notesPlan, textUnits } from "./notes-plan";

export {
  notesLength,
  notesOnly,
  notesQualityProblem,
  notesShapeProblems,
  notesTimestamps,
  withContiguousRanges,
  withShortTimes,
} from "./notes-gate";
export { type NotesPlan, notesPlan, textUnits } from "./notes-plan";

// 10-10：能一次写完就一次写完。线上 35.5 分钟的视频（渲染后约 3.4 万字）按旧的 18 000 上限先分 8 段提炼，
// 4 轮共 73.5 秒里页面只有进度条，然后才用 65 秒写；直接写的话约 3 秒出第一个字、65 秒写完，输入和输出
// 的计费也更少。45 000 字约等于带说话人的 45 分钟、三四万 token，主流模型的上下文都装得下。
// 12-09 起转录并成 20~40 秒一段再交给模型（`transcriptLines`），时间戳少了，45 000 字能装下约一个半到两小时的课。
/** A transcript up to this long (rendered) is written up in one request. */
const DIRECT_MAX_CHARS = 45_000;
/**
 * Up to this long a transcript fits any model that writes notes at all. Past it, a provider that
 * refuses the request as a bad one may be refusing its length — each words "input too long" its
 * own way — so the transcript is condensed first after all.
 */
const DIRECT_SURE_CHARS = 18_000;
/** Longer ones are condensed chunk by chunk first; a chunk holds about this much, rendered. */
const CHUNK_MAX_CHARS = 10_000;
/** This many requests in a row going through bring the outlines back up after congestion. */
const RECOVER_AFTER = 3;

// 只有一个骨架：标题和概览 → 按视频先后排的小节，时间区间只写在小节标题上 → 可选的总结。上一版「一句话总结 +
// 要点 + 经过」读着累：要点和经过把同一件事讲了两三遍；每条 12、35、50 字的上限把句子切成碎片；每行
// 末尾一个 [mm:ss]，在窄栏里折成单独一行，满屏都是时间。用户的参照是 videotranscriber.ai 的「智能
// 总结」：按话题分节从头到尾过一遍，时间只在节标题上，句子完整、讲清道理，结尾一小段归纳，结构随内容
// 变（教程讲概念和步骤，访谈讲阶段）。不让模型先判断视频类型再套模板：类型常判错，判错就整篇套错；
// 骨架通用，节内写法随内容变。
// 「每件事全文只讲一次」写明了三部分的分工，不写时模型在概览、小节和结论里把同一件事各讲一遍。
// 「不用『他提到』开头」必须写死：不写时模型按时间顺序把访谈复述一遍。「取这一节第一句话所在的那一
// 行」必须写死：不写时模型把一节的证据时间并排列出（如 [00:00][00:18]），读者不知道该点哪个。
// 两个示例故意不同：有总结的访谈和没有总结的教程，让模型看到节内写法随内容变、总结可以不写。示例只
// 演示格式，题材故意和任何真实输入无关。
// 「提炼，不是复述」「口语改写成书面语」「几件事就拆成条目」「双方的看法也要写」来自 10-01 第一次实测
// （qwen3.8-flash，5:35 访谈）：只写「句子完整、不要电报体」时，模型每节写一大段，把讲者的话按顺序换个
// 说法全讲一遍（约 1500 字，「中心思想」「不咋地」这类口语原样留着），概览把每个阶段讲一遍，主持人和
// 嘉宾的看法被整段跳过。
// 「用词不准的说法按意思改写」「不加讲者没说过的动机、态度和程度」「不写『对话里提到』」来自第二次实测：
// 篇幅和结构都对了，但「没有太多自己的中心思想」照抄，「学得比较水」写成「故意学水」，条目里写「对话里
// 确认」「对话里提到」。改写的例子故意不取自那条视频，免得只在那条上对。
// 「除了数字、专名……都用自己的话写」「一节只讲一个话题、最多 5 条」来自第三次实测：加了「忠于转录」后，
// 模型更爱照搬原句（「中心思想」还在），又把三个话题、8 条塞进最后一节。
// 笔记标题、区间时间和两层条目来自 10-01 用户拿 videotranscriber.ai 的 Git 笔记对比：用户喜欢它的呈现
// ——笔记有自己的标题，小节标题后面是醒目的时间区间，加粗概念下面分一句一条的子条目，扫一眼就懂。我们
// 保留它没有的：开头的概览（十秒知道讲了什么、结果如何）、具体的总结（它的结尾是「在人工智能赋能的时代…」
// 这类空话）和忠于转录的规则。概览不再挂「## 概览」小标题，作为标题下的导语。
// 「超过一句话就必须拆成子条目」「对照转录确认是谁的看法」和示例里成片的子条目，来自第五次实测：格式都对，
// 但模型每条要点写成一长句、一个子条目都没用，还把主持人的看法记成了嘉宾的。这两点只靠提示词和示例，不加
// 打回的检查：开了深度思考，多一轮修改就要多等两三分钟。
// 「只讲一件事就不拆，不管一句还是两句」和示例里拆与不拆混用，来自第六次实测：规则写「超过一句话就拆」、
// 示例几乎条条都拆时，模型把每条都拆成两三个子条目，连「成绩有过波动」都拆，子条目还都以「她」开头，读着碎。
// 第七次实测改成「两件以上的事才拆」后又一条都不拆了（「问了弱科、几何还是代数、大班还是小班」也写成一句），
// 模型判断不了「算几件事」，所以改成看得见的标准：有并列的几项，或要写三句以上。
// 10-01 晚用户要 videotranscriber.ai 那样的速度（几秒出字、半分钟写完）：实测开思考时 qwen3.8-flash 先想约
// 2 万字、近 3 分钟才写第一个字，所以百炼和硅基流动关掉深度思考（chat.ts），修改轮也随之变短。
// 但 flash 不思考就加原文没有的判断、记错人；同一提示词换 qwen3.8-max 不思考，两次 19~34 秒写完，
// 忠实度和开思考的 flash 相当。所以质量靠选模型，速度靠不思考。
const NOTES_SYSTEM = [
  "你是视频笔记编辑。读者在网页右栏读笔记：先看标题和标题下的概览，知道视频讲了什么、结论或结果是什么；" +
    "再按小节往下读，像读一份写得好的学习笔记，没看过视频也能读懂来龙去脉；" +
    "想听原声时，点小节标题上的时间跳回原片。",
  "",
  "写法：",
  "- 笔记是提炼，不是复述：每节只留读者要记住的事实、原因和结果；铺垫、寒暄、口头语和重复都留在转录里，" +
    "不要把讲者的话按顺序换个说法再讲一遍。",
  "- 每件事全文只讲一次：标题点明主题；概览只说主线和结果；小节讲经过、理由和细节；总结只写小节之外的归纳。",
  "- 写完整的句子，把起因、结果、条件和转折说清楚，不要压成电报体。除了数字、专名、命令和术语，" +
    "都用自己的话写，不照搬讲者的原句：口语改成简洁的书面语（如「贼多」写成「很多」），" +
    "用词不准的地方按意思换成准确的词（讲者把「主见」说成「立场」，就写「主见」）；" +
    "讲者的原话只在特别传神时用「」引一句。",
  "- 小节按视频里的先后顺序排，标题直接说出这一节的内容（如「四五年级：第一次主动要求补课」），" +
    "不用「背景介绍」「第一部分」这种空标题。一节只讲一个话题，最多 5 条，超过就按话题拆成两节；" +
    "相邻两节讲的是同一件事，才合成一节。",
  "- 节内按内容选写法：一条要点一两句话就能说完时，写成「**加粗短语**：解释」，不要拆；" +
    "要点里有并列的几项（问了几个问题、列了几个原因或步骤、两个人的不同看法），或者要写三句以上时，" +
    "加粗短语后面只留冒号，下面分一层子条目，每个子条目一句话，不要每条都用同一个主语开头。" +
    "像示例那样拆与不拆混着用。" +
    "只讲一件事的小节写成一段话，不超过 3 句；操作步骤写成编号列表；" +
    "三个以上对象在同样两个以上维度上比较时才用表格，最多 4 列。",
  "- 忠于转录：数字、人名、产品名、命令、术语照抄；转录没讲的不写，不用常识补全，" +
    "也不给讲者加上没说过的动机、态度和程度（原话是「没去」，不要写成「故意不去」；" +
    "原话是「有点紧张」，不要写成「非常害怕」）。可以把讲者自己的话归纳成观点，" +
    "但不要替讲者下转录里没有的结论。",
  "- 访谈和对话里，双方的看法、反思和分歧也要写进小节，不能只写事情经过；每个看法写清是谁的" +
    "（「主持人认为……」「她认为……」），对照转录确认是谁说的，不要把一方的话安到另一方头上；" +
    "讲者的保留意见、反例和限制条件要写进去。",
  "- 转录行首标了「说话人 1」「说话人 2」时，那是按声音分出的不同的人，编号不代表身份：" +
    "根据开场介绍、称呼、谁提问谁回答，判断谁是主持人、谁是嘉宾（转录里说了名字就用名字）；" +
    "笔记里写身份或名字，不写「说话人 1」；实在判断不了，写「一方」「另一方」。",
  "- 直接写内容，不写转述：不用「本视频」「这段视频」开头，不写「他提到」「对话里提到」「视频里说」" +
    "「主持人问」这类话；要分清是谁的看法时，写成「主持人认为……」。也不写「首先」「总之」「综上」这类空话。",
  "- 时间只写在小节标题末尾，写成区间 [起 ~ 止]（如 [01:35 ~ 02:50]，超过一小时写 [1:02:05 ~ 1:10:30]）：" +
    "起点取这一节第一句话所在那一行的时间，必须是转录里出现过的；止点取下一节的起点，最后一节写到视频结尾。" +
    "标题、概览、正文和总结里都不写时间。",
  "- 用中文写（转录是外语也用中文），术语保留原文。",
  "",
  "<example>",
  "（格式示例，内容与本视频无关：一段 6 分钟的面包店店主访谈）",
  "# 社区面包店改预订制：报废从三成降到 5%",
  "店主讲自己怎么把报废率从三成降到 5%：开店头两年凭感觉备货，每天扔掉大量面包；后来改成微信群预订、" +
    "按单烘焙。代价是路过的散客少了约四成，但回头客变多，店主认为划算。",
  "",
  "## 开店头两年：凭感觉备货，天天报废 [00:12 ~ 01:52]",
  "每天做 12 款面包，卖不完只能扔，平均剩下三成，赚的钱几乎都填了报废。雨天剩得最多，店主一度想关店。",
  "",
  "## 改成预订制：先试一个月 [01:52 ~ 04:10]",
  "- **怎么订**：顾客在微信群里下单，前一晚 9 点截止，第二天按单烤。",
  "- **砍掉一半品种**：只留卖得最好的 6 款，备料和排班都简单了。",
  "- **老顾客的反应不一**：",
  "  - 多数人第一周就习惯了提前下单，还有人拉邻居进群。",
  "  - 也有人嫌要提前一天想好吃什么，就不再来了。",
  "",
  "## 一年以后：报废降到 5%，散客变少 [04:10 ~ 06:02]",
  "- **报废降到 5% 左右**：省下的钱够再雇一个店员。",
  "- **散客少了约四成**：回头客明显增加，店主认为整体划算。",
  "- **两人对下一步看法不同**：",
  "  - 店主想再开一家只做预订的店。",
  "  - 主持人认为新店不该全做预订，店主同意留几款现烤面包给散客。",
  "",
  "## 总结",
  "- 报废的根源是凭感觉备货；按单生产把「做多少」的判断交给了顾客的提前下单。",
  "- 预订制适合熟客多的社区店，代价是放弃一部分路过的冲动消费。",
  "</example>",
  "",
  "<example>",
  "（格式示例，内容与本视频无关：一段 4 分钟的手冲咖啡教程）",
  "# 手冲咖啡入门：三个变量和四个步骤",
  "味道主要由粉水比、水温和研磨度决定。新手先固定 1:15、92°C、中细研磨，按四步冲一杯，" +
    "再根据偏酸还是偏苦，一次只调一个变量。",
  "",
  "## 先固定三个变量 [00:15 ~ 01:42]",
  "- **粉水比 1:15**：15 克粉配 225 克水，浓淡主要靠它调。",
  "- **水温 92°C**：",
  "  - 太烫容易苦，太凉容易酸。",
  "  - 没有温度计，就烧开后等 30 秒。",
  "- **研磨度中细**：颗粒像细砂糖；磨得太细会堵住滤纸，流速变慢。",
  "",
  "## 冲煮四步 [01:42 ~ 03:12]",
  "1. 先用热水润湿滤纸再倒掉，去掉纸味，也给器具预热。",
  "2. 倒 30 克水闷蒸 30 秒，让咖啡粉排气。",
  "3. 从中心向外画圈，分两次注水到 225 克。",
  "4. 总时间控制在 2 分到 2 分半。",
  "",
  "## 按味道调整 [03:12 ~ 04:05]",
  "偏酸说明萃取不足，把粉磨细一点或把水温调高；偏苦就反过来。每次只改一个变量，否则分不清是哪个起了作用。",
  "</example>",
].join("\n");

const CHUNK_SYSTEM =
  "你是视频内容分析员。请把这一段原始转录压缩成供总编辑使用的证据提纲。" +
  "提炼观点、论据、方法、例子、转折和结论，不要逐句改写，不要补充原文之外的信息。";

// 小节标题上写区间 [起 ~ 止]：用户喜欢 videotranscriber.ai 那样一眼看出这一节有多长。网页、Markdown
// 导出和 MCP 都把区间的起点做成链接；检查要求起点对得上转录的一行，止点在起点之后、不超过视频结尾。
/** The shape the notes must take, with this plan's numbers filled in. */
function formatBlock({ sections }: NotesPlan): string {
  return [
    "按下面的结构输出，不要写开场白和结尾的套话：",
    "",
    "# 标题",
    "（标题 8~20 字：点明讲什么、从什么角度讲；不照搬视频标题，不用问句、书名号和话题标签。）",
    "（标题下面紧接一段概览，不加小标题：2~3 句，不超过 120 字，只说主线和最后的结果或结论，" +
      "不要把每个阶段都讲一遍；要有视频标题之外的信息，不带时间。）",
    "",
    "## 小节标题 [起 ~ 止]",
    "小节正文",
    `（共 ${sections.min}~${sections.max} 节，按视频先后顺序覆盖开头、中段和结尾；` +
      "讲者自己分了段就沿用讲者的结构；只用 ## 标题，不要用 ###。）",
    "",
    "## 总结",
    "（可选：2~4 条小节之外的归纳，或可以照做的建议。小节已经讲完、或视频本身没有这类内容时，不写这一节。）",
  ].join("\n");
}

const lengthLine = ({ length }: NotesPlan) =>
  `全文约 ${length.min}~${length.max} 字（时间和 Markdown 符号不算）。宁可少写几节，也不要凑数。`;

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

// 12-09 学丞一批 48 份笔记：转录平均一行只有 11 个字、约 2 秒一行，每行前面的 [HH:MM:SS] 比字本身还占
// token（数字一位一个 token），写笔记的输入一半花在时间上。所以先把相邻的行并成 20~40 秒一段，一段一个
// 时间：段落起点仍是转录里真实的一行起点，检查（时间对得上转录的一行）照旧成立；小节起点最多早半分钟。
/** A line for the model reaches past this long only to finish its sentence… */
const LINE_MIN_MS = 20_000;
/** …and never past this long. */
const LINE_MAX_MS = 40_000;
/** The end of a sentence, as recognisers punctuate it, closing quote allowed. */
const SENTENCE_END = /[。！？!?…．.]["”’』」]?$/u;
/** A character after which, or before which, no space is put when lines are joined. */
const CJK_EDGE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}，。！？；：、“”‘’（）《》【】…—]/u;

function joined(a: string, b: string): string {
  return CJK_EDGE.test(a.slice(-1)) || CJK_EDGE.test(b.slice(0, 1)) ? a + b : `${a} ${b}`;
}

/**
 * The transcript as the notes model reads it: consecutive lines of one speaker joined into
 * stretches of 20–40 s, each starting at a line of the transcript and ending at a sentence's end
 * when one comes after 20 s. A change of speaker always starts a new stretch.
 */
export function transcriptLines(clean: readonly SegmentInput[]): SegmentInput[] {
  const lines: SegmentInput[] = [];
  let current: SegmentInput | null = null;
  for (const segment of clean) {
    const span = current === null ? 0 : segment.startMs - current.startMs;
    const goesOn =
      current !== null &&
      current.speaker === segment.speaker &&
      span < LINE_MAX_MS &&
      !(span >= LINE_MIN_MS && SENTENCE_END.test(current.text));
    if (current !== null && goesOn) {
      current.text = joined(current.text, segment.text);
      current.endMs = Math.max(current.endMs, segment.endMs);
    } else {
      current = { ...segment };
      lines.push(current);
    }
  }
  return lines;
}

/** `[HH:MM:SS] text` per line, with who says it in front when speakers were told apart. */
export function renderTranscript(segments: readonly SegmentInput[]): string {
  return segments
    .map((s) => {
      const who = s.speaker === undefined ? "" : `${speakerLabel(s.speaker)}：`;
      return `[${hhmmss(s.startMs)}] ${who}${s.text}`;
    })
    .join("\n");
}

/**
 * The transcript in stretches for the outlines: as few as keep each to about `CHUNK_MAX_CHARS`
 * rendered characters, and all about the same size, so none is a tail of a few lines held to the
 * same bar as a full one. (A cap of 160 lines used to cut every chunk at half that size.)
 */
function transcriptChunks(clean: readonly SegmentInput[]): SegmentInput[][] {
  const sizes = clean.map((segment) => renderTranscript([segment]).length + 1);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const count = Math.max(1, Math.ceil(total / CHUNK_MAX_CHARS));
  const chunks: SegmentInput[][] = [];
  let current: SegmentInput[] = [];
  let read = 0;
  for (const [i, segment] of clean.entries()) {
    current.push(segment);
    read += sizes[i] ?? 0;
    // Cut once this chunk's share of the whole has been read; the last one takes what is left.
    if (chunks.length < count - 1 && read * count >= total * (chunks.length + 1)) {
      chunks.push(current);
      current = [];
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Refused as a bad request (or too large a one): past `DIRECT_SURE_CHARS`, maybe for its length. */
function refusedAsBadRequest(error: unknown): boolean {
  if (!(error instanceof HttpFailure) || error.problem.kind !== "status") return false;
  return [400, 413, 422].includes(error.problem.status);
}

type Ask = (
  messages: ChatMessage[],
  signal: AbortSignal,
  onSoFar?: (soFar: SoFar) => void,
) => Promise<string>;

// 长转录的小节要从提纲里分：每段在换话题处单独标一条【新话题】，写笔记时才知道小节该从哪一行开始，
// 不标时小节只能跟着分段的边界走，而分段只按字数切。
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
    "请输出 6~12 条高信息密度要点；每条都保留原始时间戳 [HH:MM:SS]，并覆盖本段开头与结尾。" +
    "换话题的地方单独写一条「【新话题】话题名 [HH:MM:SS]」，方便后面分节。" +
    "转录标了说话人的，每条写明是哪位说的（如「说话人 2：……」），开场的自我介绍和称呼要保留。\n" +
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
    lengthLine(plan),
  ].join("\n");
}

// 修改只发这版笔记和实测出的问题，不发转录：这些问题（太长、节太多、时间写进正文、概览复述标题、
// 转述、重复、表格）不用回看原片就能改，请求也短得多。「不要把句子压短成电报体」必须写死：字数一紧，
// 模型就把每句话压短，10-01 那版 350 字上限的笔记就是这样成了电报、丢了来龙去脉；所以要它删次要的
// 细节、合并相近的小节。
/** Asks for the notes to be revised: only the notes and what was measured, no transcript. */
function revisePrompt(markdown: string, plan: NotesPlan, problems: readonly string[]): string {
  return [
    `<notes>\n${markdown}\n</notes>`,
    "",
    "上面这版笔记有下面这些问题，实测：",
    ...problems.map((problem) => `- ${problem}`),
    "",
    "请在这版的基础上修改：保留小节标题上的时间，数字和专名不变；" +
      "一段话讲了几件事，就拆成「**加粗短语**：解释」的条目；太长就删掉次要的细节、合并相近的小节，" +
      "不要把句子压短成电报体。只输出改好的笔记，不要解释。",
    "",
    formatBlock(plan),
    "",
    lengthLine(plan),
  ].join("\n");
}

export type NotesContext = ChatContext & { concurrency: number };

/** A time still arriving at the end of a text: `[00:1`, or a range as far as `[00:09 ~ 00:3`. */
const HALF_TIME = /\[[\d:\s~～\-–—至到]*$/;

/**
 * The draft people watch while the notes are written: the notes in the answer so far (`notesOnly`
 * — nothing while it may still be a lead-in, never the fence some models wrap everything in), with
 * the times as they will be saved (`withShortTimes`). A time still arriving at the end is held
 * back until it is whole: shown as it comes and shortened afterwards, the text would change under
 * the reader, where every draft should only add to the one before.
 *
 * `withContiguousRanges`, the other tidy-up made when notes are saved, is left for then: it moves
 * the end of a heading written long before, as soon as the next heading shows a gap, and a draft
 * that rewrites what was already read starts over on the page.
 */
function notesDraft(answer: string): string {
  return withShortTimes((notesOnly(answer) ?? "").replace(HALF_TIME, ""));
}

/**
 * Where progress stands while notes are written: long transcripts spend 0–60 on the chunk
 * outlines; a short one spends 0–4 on the model's thinking; the write-up runs to 90 (from 5, or
 * from 60 after outlines), a revision to 99.
 */
const PROGRESS = { outlines: 60, direct: 5, written: 90, revised: 99 } as const;

/** Thinking of this many units takes a short transcript's progress halfway through its 0–4. */
const THINKING_HALFWAY = 1_500;

/**
 * Progress while the model thinks before writing a short transcript up: rising with the thinking
 * but slower and slower, since nobody knows how long it will think, and never into the write-up.
 */
function thinkingProgress(thinking: string): number {
  const units = textUnits(thinking);
  return Math.min(PROGRESS.direct - 1, (PROGRESS.direct * units) / (units + THINKING_HALFWAY));
}

/**
 * Progress from `from` towards `to` as `text` fills the plan's length at its longest. Models are
 * told to stay within it and usually write less, so this is an estimate; it stops short of `to`,
 * which belongs to the next phase.
 */
function writingProgress(text: string, plan: NotesPlan, from: number, to: number): number {
  return from + (to - from) * Math.min(0.99, notesLength(text) / Math.max(1, plan.length.max));
}

/**
 * AI notes from a transcript: an overview, sections in video order with the start time on each
 * heading, and a conclusion when there is one to draw. A transcript goes in whole whenever it
 * plausibly fits the model (`DIRECT_MAX_CHARS`, about 45 minutes of talk): the first character is
 * on the page seconds after the job starts. Longer ones — and one past `DIRECT_SURE_CHARS` that
 * the provider refused as a bad request, perhaps for its length — are condensed chunk by chunk
 * first (`ctx.concurrency` at a time; one at a time after a 429/5xx, and back up once requests go
 * through again) and the outlines are written up together.
 * Notes that fail the quality gate are retried once with the problem named,
 * then rejected. Notes that pass but stray from the plan are sent back once to be revised — the
 * notes alone, with what was measured — and the result replaces them only if it still passes the
 * gate and has fewer problems, or as many and is shorter; a revision that fails (network, 5xx,
 * empty answer) keeps them too. At most three requests for the write-up; models cannot count
 * their own output, so the length is measured here rather than left to the prompt or
 * `max_tokens`. `live` sees the write-up (the first one and a rewrite after the gate) as it streams
 * in: the model's thinking, then the notes. A rewrite starts both over — its first report empties
 * whichever of the two the new attempt has not reached yet. Outlines and revisions are not shown.
 */
export async function writeNotes(
  ctx: NotesContext,
  input: NotesInput,
  credentials: Credentials,
  signal: AbortSignal,
  onProgress: Progress,
  live?: {
    onDraft?: (draft: string) => void;
    onThinking?: (thinking: string) => void;
    log?: (line: string) => void;
  },
): Promise<{ markdown: string; model: string }> {
  const base = openAiBase(credentials, "llm");
  // Where the time went, one phase at a time, for the worker's log.
  const phases: string[] = [];
  let phaseAt = Date.now();
  const phase = (name: string) => {
    const now = Date.now();
    phases.push(`${name} ${((now - phaseAt) / 1000).toFixed(1)}s`);
    phaseAt = now;
  };
  const clean = cleanSegments(input.segments);
  if (clean.length === 0) throw new JobFailure("llm_failed", "转录为空，无法生成笔记");
  // How many outline requests run side by side: `ctx.concurrency` until the provider pushes back,
  // then one, and up again once `RECOVER_AFTER` requests in a row have gone through — all the way
  // after a 5xx (a blip), to half of where it was after a rate limit: the width that set it off
  // would set it off again.
  let ceiling = ctx.concurrency;
  let limit = ceiling;
  let streak = 0;
  const chat = notesChat(ctx, base, credentials);
  // What every answer said it cost: outlines, write-up, rewrite and revision together.
  const spent = new Tally();
  const ask: Ask = async (messages, askSignal, onSoFar) => {
    const answer = await chat(messages, askSignal, {
      onCongestion: (rateLimited) => {
        // Requests refused together count once: only the first finds more than one lane open.
        if (rateLimited && limit > 1) ceiling = Math.max(1, Math.floor(limit / 2));
        limit = 1;
        streak = 0;
      },
      onSoFar,
      onUsage: (usage) => spent.add(usage),
    });
    if (++streak >= RECOVER_AFTER) limit = ceiling;
    return answer;
  };
  try {
    onProgress(0);
    const plan = notesPlan(clean);
    const lines = transcriptLines(clean);
    const rendered = renderTranscript(lines);
    let writeFrom: number = PROGRESS.direct;
    /** The transcript condensed chunk by chunk, for the write-up to work from. */
    const outlined = async (): Promise<string> => {
      writeFrom = PROGRESS.outlines;
      const chunks = transcriptChunks(lines);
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
          onProgress((done * PROGRESS.outlines) / chunks.length);
          return outline;
        },
      );
      phase(`${chunks.length} 段提纲`);
      return (
        "转录较长，以下是逐段证据提纲（时间戳均来自原始转录；【新话题】标出了话题切换处，可作为小节起点）：" +
        `\n\n${outlines.map((outline, i) => `### 第 ${i + 1} 段证据\n${outline}`).join("\n\n")}`
      );
    };
    const direct = rendered.length <= DIRECT_MAX_CHARS;
    let user = writeUpPrompt(input.title, plan, direct ? rendered : await outlined());
    const request = (content: string): ChatMessage[] => [
      { role: "system", content: NOTES_SYSTEM },
      { role: "user", content },
    ];

    // What was last passed on, so a rewrite's first report can empty what it has not reached. The
    // draft is the notes in the answer so far (`notesDraft`); progress moves when it does.
    const shown: SoFar = { thinking: "", answer: "" };
    const writing = ({ thinking, answer }: SoFar) => {
      const draft = notesDraft(answer);
      if (thinking !== shown.thinking) {
        shown.thinking = thinking;
        live?.onThinking?.(thinking);
      }
      const moved = draft !== shown.answer;
      if (moved) {
        shown.answer = draft;
        live?.onDraft?.(draft);
      }
      if (draft === "") {
        if (writeFrom === PROGRESS.direct) onProgress(thinkingProgress(thinking));
      } else if (moved) onProgress(writingProgress(draft, plan, writeFrom, PROGRESS.written));
    };
    // What is checked and saved is the notes in the answer; one with no heading at all stays as
    // it is, for the gate to name what is wrong with it.
    const notesIn = (answer: string) => notesOnly(answer) ?? answer;
    const first = await ask(request(user), signal, writing).catch(async (error: unknown) => {
      // Nothing is billed for a refused request, and nothing of it was shown: condense, and ask
      // once more with the outlines. Whatever else went wrong, or a refusal of a transcript every
      // model takes, fails the job as it is.
      const mayBeLength = direct && rendered.length > DIRECT_SURE_CHARS;
      if (!mayBeLength || !refusedAsBadRequest(error)) throw error;
      user = writeUpPrompt(input.title, plan, await outlined());
      return ask(request(user), signal, writing);
    });
    phase("写正文");
    let markdown = notesIn(first);
    let problem = notesQualityProblem(markdown, clean);
    if (problem !== null) {
      const retry =
        `\n\n上次结果不合格（${problem}）。` +
        "请重新生成完整笔记，必须综合提炼而不是逐句复述，并严格满足全部输出要求。";
      markdown = notesIn(await ask(request(user + retry), signal, writing));
      problem = notesQualityProblem(markdown, clean);
      phase("不合格重写");
    }
    if (problem !== null) throw new JobFailure("llm_failed", `AI 返回的笔记质量未达标：${problem}`);

    const found = notesShapeProblems(markdown, plan, input.title);
    if (found.length > 0) {
      // These notes already passed the gate: a failed revision keeps them rather than failing the
      // job. Only a cancelled job stops here. The draft and thinking stay as they were; only
      // progress moves.
      onProgress(PROGRESS.written);
      const revising = ({ answer }: SoFar) =>
        onProgress(writingProgress(answer, plan, PROGRESS.written, PROGRESS.revised));
      const revised = await ask(request(revisePrompt(markdown, plan, found)), signal, revising)
        .then(notesIn)
        .catch((error: unknown) => {
          if (signal.aborted) throw error;
          return null;
        });
      if (revised !== null) {
        const left = notesShapeProblems(revised, plan, input.title);
        const better =
          left.length < found.length ||
          (left.length === found.length && notesLength(revised) < notesLength(markdown));
        if (better && notesQualityProblem(revised, clean) === null) markdown = revised;
      }
      phase(`修订（${found.length} 处）`);
    }
    live?.log?.(`笔记用时：${phases.join("，")}`);
    onProgress(100);
    return { markdown: withContiguousRanges(withShortTimes(markdown)), model: credentials.model };
  } catch (error) {
    throw providerFailure("llm", providerLabel(credentials), error);
  } finally {
    // A failed job was billed for what it got too.
    const used = spent.line();
    if (used !== null) live?.log?.(`笔记${used}（${credentials.model}）`);
  }
}
