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
  | { phase: "generating"; progress: number }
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
  segments: Segment[];
  transcriptRevision: number;
  notes: MockNotes | null;
  notesJob: NotesJob | null;
  mediaExpiresAt: string | null;
};

export type MockProvider = {
  slot: ProviderSlot;
  provider: ProviderKind;
  baseUrl: string | null;
  model: string;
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
    id: "u_disabled",
    email: "former@verbatim.test",
    name: "老周",
    role: "member",
    disabled: true,
    createdAt: isoAgo(60 * DAY),
    password: "mock-former-pass",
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

export function makeSegments(durationMs: number, lines: readonly string[]): Segment[] {
  const segments: Segment[] = [];
  let at = 1_200;
  let index = 0;
  while (at < durationMs - 2_000) {
    const text = lines[index % lines.length] ?? "";
    const length = 2_800 + ((index * 1_373) % 3_400);
    const end = Math.min(durationMs, at + length);
    segments.push({ index, startMs: at, endMs: end, text });
    // An occasional longer pause starts a new paragraph.
    at = end + (index % 9 === 8 ? 7_500 : 250);
    index += 1;
  }
  return segments;
}

export function linesFor(platform: Platform, language: string | null): readonly string[] {
  return platform === "youtube" || language === "en" ? enLines : zhLines;
}

export function makeNotesMarkdown(title: string, segments: readonly Segment[]): string {
  const at = (i: number) =>
    formatTimestamp(segments[Math.min(i, segments.length - 1)]?.startMs ?? 0);
  const english = segments[0]?.text.match(/^[A-Za-z]/) !== null;
  if (english) {
    return [
      `# ${title}`,
      "",
      "## Key ideas",
      "",
      `- **Tokenization** splits the text before anything else happens [${at(1)}]`,
      `- **Attention** mixes information between tokens using query/key/value [${at(3)}]`,
      `  - scores come from query · key, normalised with softmax [${at(5)}]`,
      `- **Residual connections** keep deep stacks trainable [${at(11)}]`,
      "",
      "## Worth remembering",
      "",
      `> The whole architecture is simpler than it looks. [${at(14)}]`,
      "",
      "Formula: `softmax(QK^T / sqrt(d)) V`",
    ].join("\n");
  }
  return [
    `# ${title}`,
    "",
    "## 要点",
    "",
    `1. **特征向量**：变换后方向不变、只被拉伸的向量 [${at(3)}]`,
    `2. **特征值**：对应的拉伸倍数，可正可负可为零 [${at(4)}]`,
    `3. 求法：解特征方程 \`det(A − λI) = 0\` [${at(9)}]`,
    "",
    "## 为什么有用",
    "",
    `- 对角化让矩阵高次幂好算 [${at(16)}]`,
    `  - 例子：斐波那契数列通项 [${at(17)}]`,
    `- 主成分分析就是找协方差矩阵的特征向量 [${at(19)}]`,
    "",
    "## 易错点",
    "",
    `> 特征向量不唯一，任何非零倍数都算 [${at(12)}]`,
    "",
    "| 矩阵 | 特征值 |",
    "| --- | --- |",
    "| 旋转 | 一般为复数 |",
    "| 对称 | 一定是实数 |",
    "",
    "练习：证明对称矩阵的特征值一定是实数。",
  ].join("\n");
}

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
};

function build(ownerId: string, seed: SeedVideo, now: number): MockVideo {
  const ready = seed.transcript.phase === "ready";
  const segments = ready
    ? makeSegments(seed.durationMs, linesFor(seed.platform, seed.language))
    : [];
  const id = randomId("v");
  let notes: MockNotes | null = null;
  if (ready && seed.notes) {
    const markdown = makeNotesMarkdown(seed.title, segments);
    notes =
      seed.notes === "ai"
        ? {
            markdown,
            revision: 1,
            edited: false,
            model: "deepseek-chat",
            stale: false,
            updatedAt: isoAgo(seed.ageMs - 10 * 60_000, now),
          }
        : {
            markdown: `${markdown}\n\n我自己的补充：这一段第二遍再看。`,
            revision: 3,
            edited: true,
            model: "deepseek-chat",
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
    mediaExpiresAt: seed.media ? isoAgo(-5 * DAY, now) : null,
  };
}

export function seedVideos(now = Date.now()): MockVideo[] {
  const admin: SeedVideo[] = [
    {
      title: "【线性代数】特征值与特征向量的几何意义",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1ys411472E",
      durationMs: 14 * 60_000 + 32_000,
      ageMs: 2 * HOUR,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
    },
    {
      title: "How transformers read text",
      platform: "youtube",
      sourceUrl: "https://www.youtube.com/watch?v=wjZofJX0v4M",
      durationMs: 9 * 60_000 + 5_000,
      ageMs: 5 * HOUR,
      language: "en",
      origin: "platform_subtitles",
      transcript: { phase: "ready" },
      notes: "edited_stale",
    },
    {
      title: "三分钟讲清楚复利",
      platform: "douyin",
      sourceUrl: "https://www.douyin.com/video/7300000000000000000",
      durationMs: 3 * 60_000 + 12_000,
      ageMs: 8 * HOUR,
      language: "zh",
      transcript: { phase: "ready" },
      notesJob: { phase: "failed", error: "llm_quota_exceeded", detail: null },
      media: true,
    },
    {
      title: "播客：第 42 期 学习方法",
      platform: "web",
      sourceUrl: "https://media.example.com/podcast/episode-42.mp3",
      durationMs: 11 * 60_000,
      ageMs: 3 * 60_000,
      language: "zh",
      transcript: { phase: "transcribing", progress: 35 },
    },
    {
      title: "小鹅通：认知心理学第 3 讲",
      platform: "xiaoe",
      sourceUrl: "https://appabc123.h5.xiaoeknow.com/v1/course/video/v_abc123",
      durationMs: 8 * 60_000,
      ageMs: 2 * 60_000,
      language: "zh",
      transcript: { phase: "queued", queuedAt: now - 2 * 60_000 },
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
      title: "公开课：失效的链接",
      platform: "web",
      sourceUrl: "https://media.example.com/lectures/missing.mp4",
      durationMs: 5 * 60_000,
      ageMs: 30 * HOUR,
      language: null,
      transcript: { phase: "failed", error: "download_failed", detail: null },
    },
    {
      title: "讲座录音：如何做文献综述",
      platform: "upload",
      sourceUrl: null,
      durationMs: 7 * 60_000 + 40_000,
      ageMs: 2 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
      media: true,
    },
    {
      title: "【概率论】贝叶斯定理直觉",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1R4411o7BS",
      durationMs: 10 * 60_000,
      ageMs: 3 * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notesJob: { phase: "generating", progress: 20 },
    },
  ];
  // Older finished videos so the list has a second page.
  for (let i = 1; i <= 16; i += 1) {
    admin.push({
      title: `旧视频 #${i}：读书会分享`,
      platform: i % 2 === 0 ? "upload" : "web",
      sourceUrl: i % 2 === 0 ? null : `https://media.example.com/archive/${i}.m4a`,
      durationMs: (4 + (i % 5)) * 60_000,
      ageMs: (4 + i) * DAY,
      language: "zh",
      transcript: { phase: "ready" },
      notes: "ai",
    });
  }
  const member: SeedVideo[] = [
    {
      title: "Member 的第一个视频",
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1GJ411x7h7",
      durationMs: 6 * 60_000,
      ageMs: 4 * HOUR,
      language: "zh",
      transcript: { phase: "ready" },
    },
  ];
  return [
    ...admin.map((seed) => build("u_admin", seed, now)),
    ...member.map((seed) => build("u_member", seed, now)),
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
          model: "qwen-audio-3.0-asr-flash",
          apiKey: "mock-dashscope-key-7Q2k",
          updatedAt: isoAgo(10 * DAY, now),
        },
        {
          slot: "llm",
          provider: "openai_compatible",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          apiKey: "mock-llm-key-9fA1",
          updatedAt: isoAgo(10 * DAY, now),
        },
      ],
    ],
    ["u_member", []],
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
  ];
}

export const speechModels = [
  "qwen-audio-3.0-asr-flash",
  "paraformer-v2",
  "FunAudioLLM/SenseVoiceSmall",
  "Qwen/Qwen3-ASR-1.7B",
];
export const chatModels = ["deepseek-chat", "deepseek-reasoner", "qwen-plus", "qwen-max"];
