// Seed data for the development mock API. Credentials here exist only in this mock.
import type {
  JobErrorCode,
  Platform,
  ProviderKind,
  ProviderSlot,
  Role,
  Segment,
  TokenKind,
  TranscriptOrigin,
} from "@verbatim/contract";
import { formatTimestamp } from "@verbatim/core";

export type MockUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
  password: string;
};

export type TranscriptJob =
  | { phase: "queued"; queuedAt: number }
  | { phase: "fetching"; ticks: number }
  | { phase: "transcribing"; progress: number }
  | { phase: "ready" }
  | { phase: "failed"; error: JobErrorCode; detail: string | null };

export type NotesJob =
  | { phase: "queued"; queuedAt: number }
  /**
   * `ticks` since the simulated model started; `thinking` and `draft` are what it has thought and
   * written so far.
   */
  | {
      phase: "generating";
      progress: number;
      ticks?: number;
      thinking?: string | null;
      draft?: string | null;
    }
  | { phase: "failed"; error: JobErrorCode; detail: string | null };

export type MockNotes = {
  markdown: string;
  revision: number;
  edited: boolean;
  model: string | null;
  stale: boolean;
  updatedAt: string;
};

export type MockVideo = {
  id: string;
  ownerId: string;
  title: string;
  platform: Platform;
  sourceUrl: string | null;
  sourceKey: string;
  durationMs: number | null;
  createdAt: string;
  language: string | null;
  transcript: TranscriptJob;
  /** What the next transcript run will do; `null` succeeds. */
  failWith: JobErrorCode | null;
  origin: TranscriptOrigin;
  /** What a (re-)transcription hears, when not the default lecture; see `Line`. */
  script?: readonly Line[];
  segments: Segment[];
  transcriptRevision: number;
  /**
   * The text is ready but the voices are still being told apart: `ticks` counts up once the video
   * has been looked at (`seen`), then the segments are replaced with their speakers.
   */
  speakersPending?: { seen: boolean; ticks: number };
  notes: MockNotes | null;
  notesJob: NotesJob | null;
  /** When the server kept the audio after transcription; null when it has none. */
  mediaKeptAt: string | null;
  /** The size of that audio, or of the original while it waits. */
  audioBytes: number;
  /**
   * The server still has the original file: uploads and extension imports until they are
   * transcribed, and a while after a failure. With kept audio, what transcribing again needs.
   */
  original: boolean;
  /**
   * The cover the server keeps for it (Bilibili and YouTube have one, everything else none);
   * `missing` claims one but has no picture behind it, so the page has to fall back.
   */
  cover: MockCover | "missing" | null;
  /** It was transcribed again and that failed: why. The transcript there is the earlier one. */
  retryFailed?: { error: JobErrorCode; detail: string | null };
  /** Stretches of the audio with sound that came back without text. */
  gaps?: { startMs: number; endMs: number }[];
  /** Voices were to be told apart and are not: why, in plain words. */
  speakersMissing?: string;
  /** The series it is part of (`MockSeries` in app.ts), and its place there. */
  series?: { id: string; index: number };
};

export type MockCover = { label: string; shade: number };

export type MockProvider = {
  slot: ProviderSlot;
  provider: ProviderKind;
  baseUrl: string | null;
  model: string;
  /** 百炼 speech slots: also tell who speaks when. */
  speakers?: boolean;
  /** Speech slots: the last refusal for the account, as the settings page shows it. */
  refused?: { detail: string; at: string } | null;
  apiKey: string;
  updatedAt: string;
};

export type MockToken = {
  id: string;
  ownerId: string;
  name: string;
  kind: TokenKind;
  secret: string;
  createdAt: string;
  lastUsedAt: string | null;
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** About what the server keeps per minute of audio (AAC at ~128 kbit/s). */
export function audioBytesFor(durationMs: number): number {
  return Math.round((durationMs / 60_000) * 0.94 * 1024 * 1024);
}

export function isoAgo(ms: number, now = Date.now()): string {
  return new Date(now - ms).toISOString();
}

export function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

export const seedUsers = (): MockUser[] => [
  {
    id: "u_admin",
    email: "admin@verbatim.test",
    name: "站长",
    role: "admin",
    disabled: false,
    createdAt: isoAgo(90 * DAY),
    password: "mock-admin-pass",
  },
  {
    id: "u_member",
    email: "member@verbatim.test",
    name: "小林",
    role: "member",
    disabled: false,
    createdAt: isoAgo(30 * DAY),
    password: "mock-member-pass",
  },
  {
    id: "u_longname",
    // Long-text stress: a 50-character name (the contract's maximum) and a long address.
    email:
      "ouyang.zhangsan.graduate-school.computer-science@mail.department.university.example.edu.cn",
    name: "欧阳长名字测试用户（研究生院计算机科学与技术系人工智能方向二〇二六级博士研究生兼助教团队负责人）",
    role: "member",
    disabled: false,
    createdAt: isoAgo(12 * DAY),
    password: "mock-longname-pass",
  },
  {
    id: "u_disabled",
    email: "former@verbatim.test",
    name: "老周",
    role: "member",
    disabled: true,
    createdAt: isoAgo(60 * DAY),
    password: "mock-former-pass",
  },
  {
    id: "u_weak",
    // A password from before passwords were checked: right, and too easy to guess. Signing in
    // with it is refused, and the sign-in page asks for a new one. The other passwords here pass.
    email: "weak@verbatim.test",
    name: "阿杰",
    role: "member",
    disabled: false,
    createdAt: isoAgo(45 * DAY),
    password: "12345678.Abc",
  },
];

// ---------------------------------------------------------------- transcripts

const zhLines = [
  "今天我们讲的是线性代数里最重要的一个概念，也就是特征值和特征向量。",
  "先回忆一下矩阵乘向量的几何意义：它把空间里的每一个点搬到另一个位置。",
  "大多数向量在变换之后方向都会改变，但有一些特殊的向量只是被拉长或者缩短。",
  "这些方向不变的向量，就叫做这个变换的特征向量。",
  "被拉伸的倍数，就是对应的特征值，它可以是正数、负数，甚至是零。",
  "我们来看一个具体的例子，这是一个二乘二的矩阵。",
  "把它作用在 x 轴上的单位向量上，你会发现结果不再落在 x 轴上。",
  "但是沿着这条对角线方向的向量，变换后仍然在这条线上。",
  "所以这条对角线就是一个特征方向，拉伸倍数是三。",
  "怎么把它们算出来呢？关键是解特征方程，也就是行列式等于零。",
  "行列式等于零意味着这个变换把空间压扁了，至少丢掉了一个维度。",
  "解出来的每一个 λ，再代回去求零空间，就得到了对应的特征向量。",
  "这里有一个常见的误区：特征向量不是唯一的，任何非零倍数都算。",
  "所以我们通常会把它归一化，让长度等于一，方便比较。",
  "接下来看看特征值为什么这么有用。",
  "如果一个矩阵有足够多的特征向量，我们就可以把它对角化。",
  "对角化之后，计算矩阵的高次幂就变得非常简单。",
  "比如斐波那契数列，就可以用这个方法直接写出通项公式。",
  "在物理里，特征值对应振动的固有频率。",
  "在数据分析里，主成分分析本质上也是在找协方差矩阵的特征向量。",
  "好，我们停一下，大家想一想旋转矩阵有没有实数特征值。",
  "答案是一般没有，因为旋转会改变所有非零向量的方向。",
  "这正好说明特征值可能是复数，复数特征值和旋转有密切关系。",
  "最后留一个练习：证明对称矩阵的特征值一定是实数。",
  "下节课我们会讲奇异值分解，它可以看成特征分解的推广。",
];

const enLines = [
  "Welcome back. Today we are going to talk about how transformers actually read text.",
  "The first step is tokenization, which splits the input into small pieces.",
  "Each token is then mapped to a vector, which we call an embedding.",
  "Attention lets every token look at every other token in the sequence.",
  "The query, key and value projections are just three learned matrices.",
  "We take the dot product of queries and keys to get attention scores.",
  "Softmax turns those scores into weights that sum to one.",
  "Then we use the weights to mix the value vectors together.",
  "Multi-head attention simply runs several of these in parallel.",
  "Positional information is added so the model knows the order of tokens.",
  "After attention comes a feed-forward network applied to each position.",
  "Residual connections and layer normalization keep training stable.",
  "Stacking many of these blocks gives the model its depth.",
  "At the end, a linear layer predicts the next token.",
  "That is really the whole architecture, surprisingly simple once you see it.",
  "Let's pause here and look at a concrete example with real numbers.",
];

/** One line of a script: plain text, or `[speaker, text]` when speakers are told apart. */
export type Line = string | readonly [speaker: number, text: string];

/**
 * A two-person interview as a recogniser that tells voices apart returns it: the host (speaker 0)
 * and the guest (speaker 1) take turns, sometimes over several sentences.
 */
export const interviewLines: readonly Line[] = [
  [0, "欢迎收听本期节目。今天的嘉宾刚读完博士，我们想聊聊她是怎么学习的。"],
  [1, "谢谢邀请，很高兴来聊。"],
  [0, "先从小时候说起吧，你小时候成绩一直都很好吗？"],
  [1, "其实有过波动，三年级的时候下滑得挺厉害。"],
  [1, "那时候我妈没有骂我，而是陪我把错题一道一道重新做了一遍。"],
  [0, "这个习惯后来保留下来了吗？"],
  [1, "保留下来了，到现在我读论文也会把没看懂的地方单独记下来，过几天再看一遍。"],
  [0, "很多听众说自己读论文很慢，你有什么建议？"],
  [1, "第一遍别逐字读，先看摘要、图和结论，判断它值不值得细读。"],
  [1, "值得的话第二遍再看方法部分，边读边写下自己的问题。"],
  [0, "那遇到完全看不懂的公式怎么办？"],
  [1, "先跳过，看作者拿它得出了什么结论；回头再补背景知识，通常就顺了。"],
  [0, "最后，给正在读研的同学一句话吧。"],
  [1, "别怕慢，每天往前推一点，半年后回头看会很惊讶。"],
  [0, "好，谢谢你的分享，我们下期再见。"],
];

export function makeSegments(durationMs: number, lines: readonly Line[]): Segment[] {
  const segments: Segment[] = [];
  let at = 1_200;
  let index = 0;
  while (at < durationMs - 2_000) {
    const line = lines[index % lines.length] ?? "";
    const length = 2_800 + ((index * 1_373) % 3_400);
    const end = Math.min(durationMs, at + length);
    if (typeof line === "string") {
      segments.push({ index, startMs: at, endMs: end, text: line });
    } else {
      segments.push({ index, startMs: at, endMs: end, text: line[1], speaker: line[0] });
    }
    // An occasional longer pause starts a new paragraph.
    at = end + (index % 9 === 8 ? 7_500 : 250);
    index += 1;
  }
  return segments;
}

/** A script as it reads before its speakers are told apart. */
export const withoutSpeakers = (lines: readonly Line[]): string[] =>
  lines.map((line) => (typeof line === "string" ? line : line[1]));

export function linesFor(platform: Platform, language: string | null): readonly string[] {
  return platform === "youtube" || language === "en" ? enLines : zhLines;
}

/** What the simulated model thinks before writing notes, revealed a few ticks at a time. */
export const MOCK_THINKING = [
  "先通读转录。开头在讲为什么要关心某一类特殊的向量，中间给了一个二乘二矩阵的例子，" +
    "后半段讲怎么求、为什么有用，最后提醒了一个常见误区。",
  "",
  "概览要说清主线：这类向量是什么、怎么求、拿来做什么。不复述标题，也不写「本视频介绍了」。",
  "",
  "分节按视频顺序：定义和几何直觉一节，求法一节（特征方程、代回求零空间），" +
    "用途一节（对角化、斐波那契通项、振动频率、主成分分析），最后单独一节讲误区。",
  "",
  "用途那节有四件事，拆成加粗条目；求法是步骤，写成编号列表。时间只写在小节标题上，" +
    "取每节开始那一句的时间。数字和术语照抄转录，讲者没说的不补。",
  "",
  "篇幅大约八百字以内，宁可少一节也不要凑。好，开始写。",
].join("\n");

/**
 * Notes in the shape the real writer asks for: a `#` title with a short overview under it, then
 * sections in video order with a time range `[start ~ end]` on each heading only (a section ends
 * where the next starts, the last at the end of the transcript), and an optional `## 总结`. Always
 * in Chinese, English terms kept, as the real notes are; the English video's notes show a note
 * without 总结.
 */
export function makeNotesMarkdown(_title: string, segments: readonly Segment[]): string {
  const at = (i: number) =>
    formatTimestamp(segments[Math.min(i, segments.length - 1)]?.startMs ?? 0);
  const end = formatTimestamp(segments.at(-1)?.endMs ?? 0);
  if (segments[0]?.speaker !== undefined) {
    return [
      "# 一位博士的学习方法：错题重做、论文分两遍读",
      "嘉宾从小学时一次成绩下滑讲起：母亲陪她把错题重新做一遍，这个习惯一直保留到读论文。" +
        "她建议论文分两遍读，先判断值不值得细读，再带着问题读方法部分。",
      "",
      `## 小时候的波动和一个习惯 [${at(2)} ~ ${at(7)}]`,
      "- **三年级成绩下滑**：母亲没有责骂，而是陪她把错题一道一道重新做了一遍。",
      "- **保留至今**：读论文时把没看懂的地方单独记下来，过几天再看一遍。",
      "",
      `## 怎么读论文 [${at(7)} ~ ${at(12)}]`,
      "1. 第一遍不逐字读，先看摘要、图和结论，判断值不值得细读。",
      "2. 值得的话第二遍再看方法部分，边读边写下自己的问题。",
      "3. 看不懂的公式先跳过，看作者用它得出了什么结论，回头再补背景知识。",
      "",
      `## 给读研同学的话 [${at(12)} ~ ${end}]`,
      "别怕慢，每天往前推一点，半年后回头看会很惊讶。",
    ].join("\n");
  }
  const english = segments[0]?.text.match(/^[A-Za-z]/) !== null;
  if (english) {
    return [
      "# Transformer 怎么读文本：从 token 到预测下一个 token",
      "输入先被切成 token、映射成 embedding，再由 attention 让每个 token 看到序列里的其他所有 token。" +
        "很多个这样的 block 堆叠起来，最后由一个 linear 层预测下一个 token；看懂之后，整个架构出奇地简单。",
      "",
      `## 从文字到向量 [${at(1)} ~ ${at(3)}]`,
      "输入先经过 tokenization 切成小片段，也就是 token；每个 token 再映射成一个向量，称为 embedding。",
      "",
      `## Attention 怎么算 [${at(3)} ~ ${at(10)}]`,
      "Attention 让序列里的每个 token 都能看到其他所有 token，计算分四步：",
      "",
      "1. 用三个学出来的矩阵，把 token 投影成 query、key 和 value。",
      "2. query 和 key 做点积，得到 attention score。",
      "3. softmax 把这些分数变成加起来等于 1 的权重。",
      "4. 用这些权重把 value 向量混合起来。",
      "",
      "- **Multi-head attention**：把上面的计算并行跑好几份。",
      "- **Positional information**：额外加入位置信息，模型才知道 token 的先后顺序。",
      "",
      `## Attention 之后：一个 block 的其余部分 [${at(10)} ~ ${end}]`,
      "- **一个 block 里还有两样**：",
      "  - feed-forward network：attention 之后，对每个位置各自做一次前馈计算。",
      "  - residual connection 和 layer normalization：让训练保持稳定。",
      "- **堆叠**：很多个这样的 block 叠起来，模型才有深度；最后由一个 linear 层预测下一个 token。",
    ].join("\n");
  }
  return [
    "# 特征值与特征向量：方向不变的向量，怎么求，有什么用",
    "特征向量是线性变换下方向不变、只被拉长或缩短的向量，拉伸的倍数就是特征值。" +
      "求法是解特征方程 `det(A − λI) = 0`，再把每个 λ 代回去求零空间；" +
      "有了足够多的特征向量就能把矩阵对角化，高次幂、振动频率和主成分分析都因此好算。",
    "",
    `## 特征向量与特征值是什么 [${at(1)} ~ ${at(9)}]`,
    "矩阵乘向量会把空间里的每个点搬到别处，大多数向量的方向随之改变；少数向量只被拉长或缩短，" +
      "这些方向不变的向量就是特征向量，拉伸的倍数就是特征值，可以是正数、负数，甚至是零。" +
      "课上的二乘二矩阵里，x 轴上的单位向量变换后离开了 x 轴，沿对角线的向量却仍在这条线上，" +
      "所以对角线是一个特征方向，拉伸倍数是三。",
    "",
    `## 怎么求出来 [${at(9)} ~ ${at(14)}]`,
    "1. 解特征方程 `det(A − λI) = 0`：行列式为零意味着变换把空间压扁了，至少丢掉一个维度。",
    "2. 把解出的每个 λ 代回去求零空间，得到对应的特征向量。",
    "3. 特征向量不唯一，任何非零倍数都算，所以通常归一化到长度为一，方便比较。",
    "",
    `## 为什么有用 [${at(14)} ~ ${at(20)}]`,
    "- **对角化**：",
    "  - 特征向量足够多时，可以把矩阵对角化。",
    "  - 对角化之后，计算高次幂就变得非常简单，斐波那契数列的通项公式就能这样直接写出来。",
    "- **物理**：特征值对应振动的固有频率。",
    "- **数据分析**：主成分分析本质上是在找协方差矩阵的特征向量。",
    "",
    `## 旋转矩阵与复数特征值 [${at(20)} ~ ${end}]`,
    "旋转会改变所有非零向量的方向，所以旋转矩阵一般没有实数特征值。" +
      "这正好说明特征值可能是复数，而复数特征值和旋转关系密切。",
    "",
    "## 总结",
    "- 特征向量是变换下方向不变的向量，特征值是它被拉伸的倍数。",
    "- 课后练习：证明对称矩阵的特征值一定是实数。",
    "- 下节课讲奇异值分解，它可以看成特征分解的推广。",
  ].join("\n");
}

// ---------------------------------------------------------------- covers

const COVER_COLORS = ["#6b5a4e", "#3f5068", "#5b4a66", "#4b6158", "#6a4d55", "#55565f", "#4d5f6e"];

/** A stand-in for a platform's cover picture: a 16:9 SVG with a word on it. */
export function coverSvg({ label, shade }: MockCover): string {
  const color = COVER_COLORS[shade % COVER_COLORS.length];
  const text = label.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  return [
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 480 270'>",
    `<rect width='480' height='270' fill='${color}'/>`,
    "<circle cx='392' cy='54' r='132' fill='#fff' fill-opacity='.09'/>",
    "<rect x='34' y='206' width='120' height='8' rx='4' fill='#fff' fill-opacity='.35'/>",
    `<text x='32' y='182' font-family='-apple-system,PingFang SC,sans-serif' font-size='46' font-weight='700' fill='#fff'>${text}</text>`,
    "</svg>",
  ].join("");
}

const cover = (label: string, shade: number): MockCover => ({ label, shade });

type SeedVideo = {
  title: string;
  platform: Platform;
  sourceUrl: string | null;
  durationMs: number;
  ageMs: number;
  language: string | null;
  transcript: TranscriptJob;
  failWith?: JobErrorCode | null;
  origin?: TranscriptOrigin;
  notes?: "ai" | "edited_stale" | null;
  notesJob?: NotesJob | null;
  media?: boolean;
  /** Whether the original is still on the server; by default, until it is transcribed. */
  original?: boolean;
  /** What is said, when it is not the default lecture for the platform and language. */
  script?: readonly Line[];
  /** The script's speakers are not told apart yet: the text reads without them for now. */
  speakersPending?: boolean;
  /** Markdown appended to the generated notes (long-text stress cases). */
  notesExtra?: string;
  notesModel?: string;
  cover?: MockCover | "missing";
  retryFailed?: MockVideo["retryFailed"];
  gaps?: MockVideo["gaps"];
  speakersMissing?: string;
};

function build(ownerId: string, seed: SeedVideo, now: number): MockVideo {
  const ready = seed.transcript.phase === "ready";
  const lines = seed.script ?? linesFor(seed.platform, seed.language);
  const segments = ready
    ? makeSegments(seed.durationMs, seed.speakersPending ? withoutSpeakers(lines) : lines)
    : [];
  const id = randomId("v");
  let notes: MockNotes | null = null;
  if (ready && seed.notes) {
    const base = makeNotesMarkdown(seed.title, segments);
    const markdown = seed.notesExtra ? `${base}\n\n${seed.notesExtra}` : base;
    const model = seed.notesModel ?? "deepseek-chat";
    notes =
      seed.notes === "ai"
        ? {
            markdown,
            revision: 1,
            edited: false,
            model,
            stale: false,
            updatedAt: isoAgo(seed.ageMs - 10 * 60_000, now),
          }
        : {
            markdown: `${markdown}\n\n我自己的补充：这一段第二遍再看。`,
            revision: 3,
            edited: true,
            model,
            stale: true,
            updatedAt: isoAgo(seed.ageMs - 2 * HOUR, now),
          };
  }
  return {
    id,
    ownerId,
    title: seed.title,
    platform: seed.platform,
    sourceUrl: seed.sourceUrl,
    sourceKey: seed.sourceUrl ?? `upload:${id}`,
    durationMs: ready || seed.transcript.phase === "transcribing" ? seed.durationMs : null,
    createdAt: isoAgo(seed.ageMs, now),
    language: ready ? seed.language : null,
    transcript: seed.transcript,
    failWith: seed.failWith ?? null,
    origin: seed.origin ?? "asr",
    segments,
    transcriptRevision: ready ? (seed.notes === "edited_stale" ? 2 : 1) : 0,
    notes,
    notesJob: seed.notesJob ?? null,
    // Kept when the transcription finished, a few minutes after the video was added.
    mediaKeptAt: seed.media ? isoAgo(Math.max(0, seed.ageMs - 5 * 60_000), now) : null,
    audioBytes: audioBytesFor(seed.durationMs),
    original: seed.original ?? (!ready && seed.platform !== "youtube"),
    script: seed.script,
    cover: seed.cover ?? null,
    ...(ready && seed.speakersPending ? { speakersPending: { seen: false, ticks: 0 } } : {}),
    ...(ready && seed.retryFailed ? { retryFailed: seed.retryFailed } : {}),
    ...(ready && seed.gaps ? { gaps: seed.gaps } : {}),
    ...(ready && seed.speakersMissing ? { speakersMissing: seed.speakersMissing } : {}),
  };
}

// ---------------------------------------------------------------- long-text stress cases

/** A real Bilibili title: 80 characters, a run of hashtags at the end. */
export const LONG_HASHTAG_TITLE =
  "北大学霸：小时候不理解妈妈，给我安排各种学习，长大了才发现，妈妈让我学的东西最终都反哺到我成长当中#家庭教育 #育儿经验分享 #智慧父母 #家长必看 #教育规划";

export const LONG_MODEL = "Qwen/Qwen3-235B-A22B-Instruct-2507-FP8-long-context-preview";

const LONG_SOURCE_URL =
  "https://www.bilibili.com/video/BV1Xx4y1z7Ab/?spm_id_from=333.1007.tianma.3-2-7.click&vd_source=4f8e2a9c0b1d3e5f7a9c1e3b5d7f9a1c&share_source=copy_web&share_medium=iphone&bbid=XY1234567890ABCDEF&ts=1727654400";

/** What a provider sends back verbatim when it refuses: long, JSON, no spaces in places. */
const LONG_JOB_ERROR =
  '百炼返回 HTTP 400（InvalidParameter）：{"request_id":"7c1e0f3a-9b2d-4e8f-a1c3-5d7e9f0b2a4c","code":"InvalidParameter","message":"The audio duration exceeds the limit for a single request or the file could not be decoded. Supported formats: wav, mp3, m4a, aac, flac, opus, webm; maximum duration per segment is 300 seconds; sample rate must be at least 8000 Hz.","param":"input.audio","details":[{"segment":17,"offset_ms":5100000,"reason":"decode_failed:invalid_data_found_when_processing_input"},{"segment":18,"offset_ms":5400000,"reason":"duration_exceeded"}],"trace":"dashscope-gateway/v2/asr/qwen-audio-3.1-asr-flash/aliyun-cn-beijing-b/0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d"}';

const LONG_NOTES_EXTRA = [
  "## 参考链接",
  "",
  "原始讲义：https://mirrors.example-university.edu.cn/courses/2026-fall/linear-algebra/lecture-notes/chapter-07-eigenvalues-and-eigenvectors/handout-final-version-with-exercises-and-solutions.pdf?download=1&token=abcdef0123456789abcdef0123456789",
  "",
  "命令行里复现：",
  "",
  "```",
  "python -m numpy.linalg.eig --matrix '[[2, 1, 0, 0, 0, 0], [1, 2, 1, 0, 0, 0], [0, 1, 2, 1, 0, 0], [0, 0, 1, 2, 1, 0], [0, 0, 0, 1, 2, 1], [0, 0, 0, 0, 1, 2]]' --precision 12 --output eigen.json",
  "```",
  "",
  "行内的长代码：`np.linalg.eigh(np.array([[2.0, 1.0, 0.0], [1.0, 2.0, 1.0], [0.0, 1.0, 2.0]]), UPLO='L')`",
  "",
  "| 方法 | 适用矩阵 | 时间复杂度 | 数值稳定性 | 是否需要对称 | 常见实现 | 备注 |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| 幂迭代 | 稀疏大矩阵 | O(kn²) | 一般 | 否 | ARPACK | 只求最大特征值 |",
  "| QR 算法 | 稠密中小矩阵 | O(n³) | 好 | 否 | LAPACK dgeev | 求全部特征值 |",
  "| Jacobi | 对称矩阵 | O(n³) 每轮 | 很好 | 是 | LAPACK dsyevj | 精度最高 |",
].join("\n");

export function seedVideos(now = Date.now()): MockVideo[] {
  const admin: SeedVideo[] = [
    {
      title: LONG_HASHTAG_TITLE,
      platform: "bilibili",
      sourceUrl: LONG_SOURCE_URL,
      durationMs: 5 * 60_000 + 48_000,
      ageMs: 20 * 60_000,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      notesExtra: LONG_NOTES_EXTRA,
      notesModel: LONG_MODEL,
      media: true,
      cover: cover("北大学霸", 0),
    },
    {
      title:
        "How to Read a Research Paper Efficiently: A Step-by-Step Guide for Graduate Students, Including Note-Taking Strategies, Citation Management and Common Pitfalls to Avoid",
      platform: "youtube",
      sourceUrl:
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf&index=17&t=0s&pp=iAQB8AUB",
      durationMs: 47 * 60_000 + 3_000,
      ageMs: 40 * 60_000,
      language: "en",
      origin: "platform_subtitles",
      transcript: { phase: "ready" },
      notes: "ai",
      notesModel: LONG_MODEL,
      cover: cover("Research", 1),
    },
    {
      title:
        "Supercalifragilisticexpialidocious_lecture_recording_2026-09-30_final_FINAL_v3_compressed_audio_only_do_not_delete.m4a",
      platform: "upload",
      sourceUrl: null,
      durationMs: 12 * 60_000,
      ageMs: 50 * 60_000,
      language: "zh",
      // Ready, so the admin still has room for new jobs (the mock tests submit one).
      transcript: { phase: "ready" },
      notesJob: { phase: "generating", progress: 40 },
    },
    {
      title:
        "期末复习：数据结构与算法全集（第 7 讲 图论与最短路径，含 Dijkstra、Bellman-Ford、Floyd） #计算机 #考研",
      platform: "web",
      sourceUrl:
        "https://media.example-university.edu.cn/lectures/2026-fall/data-structures-and-algorithms/week-07/graph-theory-shortest-paths-dijkstra-bellman-ford-floyd-warshall/recording-full-length-1080p.mp4?signature=0123456789abcdef0123456789abcdef&expires=1727654400",
      durationMs: 95 * 60_000,
      ageMs: 70 * 60_000,
      language: null,
      transcript: { phase: "failed", error: "asr_failed", detail: LONG_JOB_ERROR },
    },
    {
      title: "【线性代数】特征值与特征向量的几何意义 #考研数学 #线性代数",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1ys411472E",
      durationMs: 14 * 60_000 + 32_000,
      ageMs: 2 * HOUR,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
      cover: cover("线性代数", 2),
    },
    {
      title: "How transformers read text #机器学习",
      platform: "youtube",
      sourceUrl: "https://www.youtube.com/watch?v=wjZofJX0v4M",
      durationMs: 9 * 60_000 + 5_000,
      ageMs: 5 * HOUR,
      language: "en",
      origin: "platform_subtitles",
      transcript: { phase: "ready" },
      notes: "edited_stale",
      cover: cover("Transformers", 3),
    },
    {
      title: "三分钟讲清楚复利 #理财",
      platform: "douyin",
      sourceUrl: "https://www.douyin.com/video/7300000000000000000",
      durationMs: 3 * 60_000 + 12_000,
      ageMs: 8 * HOUR,
      language: "zh",
      transcript: { phase: "ready" },
      notesJob: {
        phase: "failed",
        error: "llm_quota_exceeded",
        detail:
          'LLM 返回 HTTP 429（insufficient_quota）：{"error":{"message":"You exceeded your current quota, please check your plan and billing details. For more information on this error, read the docs: https://platform.example.com/docs/guides/error-codes/api-errors.","type":"insufficient_quota","param":null,"code":"insufficient_quota"}}',
      },
      media: true,
    },
    {
      title: "播客：第 42 期 学习方法 #学习方法",
      platform: "web",
      sourceUrl: "https://media.example.com/podcast/episode-42.mp3",
      durationMs: 11 * 60_000,
      ageMs: 3 * 60_000,
      language: "zh",
      transcript: { phase: "transcribing", progress: 35 },
    },
    {
      title: "小鹅通：认知心理学第 3 讲 #心理学",
      platform: "xiaoe",
      sourceUrl: "https://appabc123.h5.xiaoeknow.com/v1/course/video/v_abc123",
      durationMs: 8 * 60_000,
      ageMs: 2 * 60_000,
      language: "zh",
      transcript: { phase: "queued", queuedAt: now - 2 * 60_000 },
    },
    {
      title: "小鹅通：考研英语长难句拆解 #英语",
      platform: "xiaoe",
      sourceUrl: "https://appabc123.h5.xiaoeknow.com/v1/course/video/v_abc109",
      durationMs: 5 * 60_000,
      ageMs: 40 * DAY,
      language: "zh",
      transcript: { phase: "failed", error: "asr_quota_exceeded", detail: null },
      // Failed long ago: the original is gone and there is no kept audio, and the server cannot
      // fetch a 小鹅通 lesson itself. (A Douyin video it would simply fetch again.)
      original: false,
    },
    {
      title: "组会录音 0927",
      platform: "upload",
      sourceUrl: null,
      durationMs: 6 * 60_000,
      ageMs: 26 * HOUR,
      language: "zh",
      transcript: { phase: "failed", error: "asr_auth_failed", detail: "401 from provider" },
    },
    {
      title: "【雅思】听力精讲第 2 课：地图题 #英语",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1ielts0002",
      durationMs: 21 * 60_000,
      ageMs: 28 * HOUR,
      language: null,
      transcript: { phase: "failed", error: "asr_failed", detail: null },
      cover: cover("IELTS", 3),
    },
    {
      title: "公开课：失效的链接",
      platform: "web",
      sourceUrl: "https://media.example.com/lectures/missing.mp4",
      durationMs: 5 * 60_000,
      ageMs: 30 * HOUR,
      language: null,
      transcript: { phase: "failed", error: "download_failed", detail: null },
    },
    {
      // A transcript with holes: two stretches came back without text, and the voices were to be
      // told apart and were not.
      title: "讲座录音：如何做文献综述 #学习方法 #科研",
      platform: "upload",
      sourceUrl: null,
      durationMs: 7 * 60_000 + 40_000,
      ageMs: 2 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
      gaps: [
        { startMs: 125_000, endMs: 171_000 },
        { startMs: 298_000, endMs: 316_000 },
      ],
      speakersMissing: "区分说话人的那一步没成功（百炼返回 HTTP 500），文字照常可用",
    },
    {
      title: "访谈：一位博士的学习方法 #学习方法 #家庭教育",
      platform: "web",
      sourceUrl: "https://media.example.com/podcast/interview-phd.mp3",
      durationMs: 76_000,
      ageMs: 2 * DAY + HOUR,
      language: "zh",
      script: interviewLines,
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
    },
    {
      // Text ready, speakers still being told apart: they arrive a few ticks after the video is
      // first opened, as a new revision.
      title: "圆桌：读博这几年学到的事 #学习方法",
      platform: "web",
      sourceUrl: "https://media.example.com/podcast/roundtable-phd.mp3",
      durationMs: 76_000,
      ageMs: 2 * DAY + 2 * HOUR,
      language: "zh",
      script: interviewLines,
      speakersPending: true,
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
    },
    {
      // Transcribed again (to get the speakers) and that failed: the earlier text stays.
      title: "【概率论】贝叶斯定理直觉 #考研数学 #概率论",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1R4411o7BS",
      durationMs: 10 * 60_000,
      ageMs: 3 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notesJob: { phase: "generating", progress: 20 },
      cover: "missing",
      retryFailed: {
        error: "asr_quota_exceeded",
        detail:
          "百炼返回 HTTP 400（Arrearage）：Access denied, please make sure your account is in good standing.",
      },
    },
  ];
  // Earlier this week and weeks ago, with shared hashtags and very different lengths.
  admin.push(
    {
      title: "番茄工作法实测一个月，效率真的变高了吗 #学习方法",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1pomodoro1",
      durationMs: 9 * 60_000 + 58_000,
      ageMs: 2 * DAY + 5 * HOUR,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      cover: cover("番茄工作法", 4),
    },
    {
      title: "【高等数学】泰勒展开的来龙去脉 #考研数学 #高等数学",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1taylor001",
      durationMs: 25 * 60_000 + 10_000,
      ageMs: 9 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      cover: cover("泰勒展开", 5),
    },
    {
      title: "Machine Learning 公开课 · 第 1 讲 #机器学习",
      platform: "youtube",
      sourceUrl: "https://www.youtube.com/watch?v=jGwO_UgTS7I",
      durationMs: 65 * 60_000 + 12_000,
      ageMs: 15 * DAY,
      language: "en",
      origin: "platform_subtitles",
      transcript: { phase: "ready" },
      notes: "ai",
      cover: cover("ML · 01", 6),
    },
    {
      title:
        "如何和青春期的孩子好好沟通 #家庭教育 #亲子沟通 #一个特别特别长的话题标签用来看分类栏怎么放",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1teenager1",
      durationMs: 12 * 60_000 + 48_000,
      ageMs: 21 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      cover: cover("亲子沟通", 0),
    },
  );
  // Older finished videos so the list has a second page.
  for (let i = 1; i <= 16; i += 1) {
    admin.push({
      title: `旧视频 #${i}：读书会分享${i % 3 === 0 ? " #读书会" : ""}${i % 4 === 0 ? " #心理学" : ""}`,
      platform: i % 2 === 0 ? "upload" : "web",
      sourceUrl: i % 2 === 0 ? null : `https://media.example.com/archive/${i}.m4a`,
      durationMs: (4 + (i % 5)) * 60_000 + i * 7_000,
      ageMs: (4 + i) * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: i % 3 !== 0,
    });
  }
  // Audio kept for months: what shortening the retention deletes (the mock starts at 180 days).
  admin.push(
    {
      title: "去年秋天的组会录音 #组会",
      platform: "upload",
      sourceUrl: null,
      durationMs: 48 * 60_000,
      ageMs: 150 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
    },
    {
      title: "播客：长期主义与复利 #播客",
      platform: "web",
      sourceUrl: "https://media.example.com/podcast/long-term.mp3",
      durationMs: 62 * 60_000,
      ageMs: 100 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
    },
    {
      title: "抖音：三分钟讲清楚边际效应",
      platform: "douyin",
      sourceUrl: "https://www.douyin.com/video/7300000000000000021",
      durationMs: 3 * 60_000 + 20_000,
      ageMs: 45 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
    },
  );
  const member: SeedVideo[] = [
    {
      title: "Member 的第一个视频",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1GJ411x7h7",
      durationMs: 6 * 60_000,
      ageMs: 4 * HOUR,
      language: "zh",
      transcript: { phase: "ready" },
      cover: cover("Member", 1),
    },
    {
      title: "导师的组会点评 0815",
      platform: "upload",
      sourceUrl: null,
      durationMs: 52 * 60_000,
      ageMs: 35 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      media: true,
    },
    {
      title: "抖音：高效记笔记的三个方法 #学习方法",
      platform: "douyin",
      sourceUrl: "https://www.douyin.com/video/7300000000000000031",
      durationMs: 4 * 60_000,
      ageMs: 10 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      media: true,
    },
  ];
  const others: [string, SeedVideo][] = [
    [
      "u_longname",
      {
        title: "课程录音：机器学习导论第 3 讲",
        platform: "web",
        sourceUrl: "https://media.example.com/courses/ml-03.m4a",
        durationMs: 95 * 60_000,
        ageMs: 70 * DAY,
        language: "zh",
        transcript: { phase: "ready" },
        media: true,
      },
    ],
    [
      "u_disabled",
      {
        title: "老周的讲座录音",
        platform: "upload",
        sourceUrl: null,
        durationMs: 80 * 60_000,
        ageMs: 120 * DAY,
        language: "zh",
        transcript: { phase: "ready" },
        media: true,
      },
    ],
  ];
  return [
    ...admin.map((seed) => build("u_admin", seed, now)),
    ...member.map((seed) => build("u_member", seed, now)),
    ...others.map(([owner, seed]) => build(owner, seed, now)),
  ];
}

export function seedProviders(now = Date.now()): Map<string, MockProvider[]> {
  return new Map([
    [
      "u_admin",
      [
        {
          slot: "asr_primary",
          provider: "dashscope",
          baseUrl: null,
          model: "qwen-audio-3.1-asr-flash",
          apiKey: "mock-dashscope-key-7Q2k",
          updatedAt: isoAgo(10 * DAY, now),
        },
        {
          slot: "asr_backup",
          provider: "siliconflow",
          baseUrl: null,
          model: "Qwen/Qwen3-ASR-1.7B",
          apiKey: "mock-siliconflow-key-3xQe",
          updatedAt: isoAgo(6 * DAY, now),
        },
        {
          slot: "llm",
          provider: "openai_compatible",
          // Long-text stress: a gateway address and a model name near the contract's limits.
          baseUrl:
            "https://my-company-gateway.openai-compatible-proxy.internal.example-cloud.com.cn/api/proxy/openai/v1",
          model: LONG_MODEL,
          apiKey: "mock-llm-key-9fA1",
          updatedAt: isoAgo(10 * DAY, now),
        },
      ],
    ],
    // The three ways the speech list looks: the admin has both, 小林 none, the long name one.
    ["u_member", []],
    [
      "u_longname",
      [
        {
          slot: "asr_primary",
          provider: "siliconflow",
          baseUrl: null,
          model: "Qwen/Qwen3-ASR-1.7B",
          apiKey: "mock-siliconflow-key-Lm8d",
          updatedAt: isoAgo(3 * DAY, now),
        },
      ],
    ],
  ]);
}

export function seedTokens(now = Date.now()): MockToken[] {
  return [
    {
      id: "t_seed_mcp",
      ownerId: "u_admin",
      name: "DeepTutor",
      kind: "mcp",
      secret: `vbt_${crypto.randomUUID().replaceAll("-", "")}`,
      createdAt: isoAgo(7 * DAY, now),
      lastUsedAt: isoAgo(3 * HOUR, now),
    },
    {
      id: "t_seed_long",
      ownerId: "u_admin",
      // Long-text stress: the contract allows 50 characters.
      name: "DeepTutor 学习空间 · 研究生院计算机系实验室共享机器（2026 秋季学期专用）",
      kind: "mcp",
      secret: `vbt_${crypto.randomUUID().replaceAll("-", "")}`,
      createdAt: isoAgo(2 * DAY, now),
      lastUsedAt: null,
    },
    {
      id: "t_seed_nospace",
      ownerId: "u_admin",
      name: "MacBook-Pro-of-Zhangsan-Lab-Server-Shared-Account",
      kind: "extension",
      secret: `vbt_${crypto.randomUUID().replaceAll("-", "")}`,
      createdAt: isoAgo(1 * DAY, now),
      lastUsedAt: isoAgo(20 * 60_000, now),
    },
  ];
}

export const speechModels = [
  "qwen-audio-3.1-asr-flash",
  "paraformer-v2",
  "FunAudioLLM/SenseVoiceSmall",
  "Qwen/Qwen3-ASR-1.7B",
];
/**
 * What each listed vendor's speech API lists, by vendor id (`VENDORS` in core): its starting model
 * among them, so testing it as it comes does not say 「模型列表里没有」. 火山 and ElevenLabs have one
 * fixed model each. A typed address that is no listed vendor's lists `speechModels`.
 */
export const vendorSpeechModels: Readonly<Record<string, readonly string[]>> = {
  dashscope: ["qwen-audio-3.1-asr-flash", "paraformer-v2"],
  siliconflow: ["FunAudioLLM/SenseVoiceSmall", "Qwen/Qwen3-ASR-1.7B", "TeleAI/TeleSpeechASR"],
  volcengine_speech: ["bigmodel-flash"],
  openai: ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"],
  groq: ["whisper-large-v3", "whisper-large-v3-turbo", "distil-whisper-large-v3-en"],
  elevenlabs: ["scribe_v2"],
};
export const chatModels = [
  "deepseek-chat",
  "deepseek-reasoner",
  "qwen-plus",
  "qwen-max",
  LONG_MODEL,
  "meta-llama/Llama-3.3-70B-Instruct-Turbo-with-an-unusually-long-deployment-suffix-v2",
];

/** The provider's own words when a key is refused (contract: one line, at most 200 characters). */
export const LONG_PROVIDER_MESSAGE =
  'Incorrect API key provided: sk-****9fA1. You can find your API key at https://platform.example.com/account/api-keys. {"error":{"type":"invalid_request_error","code":"invalid_api_key"}}';
