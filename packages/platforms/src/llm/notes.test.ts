import { describe, expect, test } from "bun:test";
import type { SegmentInput } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import {
  cleanSegments,
  type NotesPlan,
  notesLength,
  notesPlan,
  notesQualityProblem,
  notesShapeProblems,
  notesTimestamps,
  renderTranscript,
  textUnits,
  writeNotes,
} from "./notes";

/** `count` segments spread evenly over `durationS` seconds, each with distinct text. */
function transcript(count: number, durationS: number): SegmentInput[] {
  const step = (durationS * 1000) / count;
  return Array.from({ length: count }, (_, i) => ({
    startMs: Math.round(i * step),
    endMs: Math.round((i + 1) * step),
    text: `第${i}句讲的是一个完全不同的主题编号${i * 7919}以及它的细节`,
  }));
}

const LEAD = "远程团队靠书面决策协作，会议只用来解决分歧。";
const POINTS = [
  "每个决定写成一页文档，评论区讨论代替开会",
  "跨时区团队把重叠工作时间压到每天两小时",
  "新人入职第一周只读文档，不安排任何会议",
  "季度线下聚会一次，预算按人头固定拨付",
  "周报只写阻塞和求助，进度看看板就够了",
  "招聘优先看写作样本，面试只占一半权重",
  "工具只保留三样：文档、看板和即时消息",
  "薪资按城市分三档，搬家后下个季度调整",
];

/** Notes in the shape the prompt asks for: a one-line summary, then one key point per timestamp. */
function notes(
  stamps: string[],
  { summary = "## 一句话总结", points = "## 要点", lead = LEAD } = {},
) {
  const items = stamps.map((s, i) => `- ${POINTS[i % POINTS.length]} [${s}]`);
  return [summary, lead, "", ...(points ? [points] : []), ...items].join("\n");
}

describe("notesPlan", () => {
  /** One segment of `chars` Han characters lasting `ms`. */
  const plan = (ms: number, chars: number, text = "字".repeat(chars)) =>
    notesPlan([{ startMs: 0, endMs: ms, text }]);
  const MIN = 60_000;

  test("tiers by duration, boundaries included in the shorter tier", () => {
    expect(plan(10 * MIN, 2190)).toMatchObject({
      points: { min: 3, max: 5 },
      chapters: null,
      quotes: 2,
    });
    expect(plan(10 * MIN + 1, 2190)).toMatchObject({
      points: { min: 4, max: 6 },
      chapters: { min: 3, max: 4, per: 3 },
      quotes: 2,
    });
    expect(plan(30 * MIN, 2190).chapters).toEqual({ min: 3, max: 4, per: 3 });
    expect(plan(30 * MIN + 1, 2190)).toMatchObject({
      points: { min: 5, max: 7 },
      chapters: { min: 4, max: 4, per: 2 },
      quotes: 3,
    });
    expect(plan(90 * MIN, 2190).chapters).toEqual({ min: 8, max: 10, per: 2 });
    expect(plan(90 * MIN + 1, 2190)).toMatchObject({
      points: { min: 5, max: 7 },
      chapters: { min: 10, max: 12, per: 2 },
      quotes: 3,
    });
  });

  test("an hour-scale video gets about one chapter per 8 minutes", () => {
    expect(plan(45 * MIN, 2190).chapters).toEqual({ min: 4, max: 6, per: 2 });
    expect(plan(60 * MIN, 2190).chapters).toEqual({ min: 6, max: 8, per: 2 });
  });

  test("under 300 units: up to 3 points, no chapters or quotes, whatever the duration", () => {
    expect(plan(30 * MIN, 299)).toEqual({
      durationMs: 30 * MIN,
      units: 299,
      points: { min: 1, max: 3 },
      chapters: null,
      quotes: 0,
      budget: 150,
    });
    expect(plan(30 * MIN, 300).points).toEqual({ min: 4, max: 6 });
  });

  test("the budget is a quarter of the transcript in tens, at least 150, at most the tier's cap", () => {
    expect(plan(5 * MIN, 1000).budget).toBe(250);
    expect(plan(5 * MIN, 1020).budget).toBe(260);
    expect(plan(5 * MIN, 400).budget).toBe(150);
    expect(plan(5 * MIN, 2190).budget).toBe(350);
    expect(plan(20 * MIN, 10_000).budget).toBe(800);
    expect(plan(60 * MIN, 10_000).budget).toBe(1300);
    expect(plan(120 * MIN, 10_000).budget).toBe(1500);
  });

  test("the budget never drops below what the tier's structure needs", () => {
    // 40 minutes, 1000 characters: a quarter is 250, but 40 + 5 × 30 + 4 × (16 + 30) = 374 → 380.
    expect(plan(40 * MIN, 1000)).toMatchObject({
      points: { min: 5, max: 7 },
      chapters: { min: 4, max: 5, per: 2 },
      budget: 380,
    });
    expect(plan(20 * MIN, 1000).budget).toBe(300); // 40 + 4 × 30 + 3 × 46 = 298
    expect(plan(100 * MIN, 1000).budget).toBe(650); // 40 + 5 × 30 + 10 × 46
  });

  test("English is counted in words, 1.5 units each", () => {
    expect(plan(5 * MIN, 0, "word ".repeat(800)).budget).toBe(300);
    expect(plan(5 * MIN, 800).budget).toBe(200);
    expect(textUnits("用 Claude Code 写 2 个 demo。")).toBe(9);
    expect(textUnits("かな한국，don't")).toBe(5.5);
  });
});

describe("notesQualityProblem", () => {
  const segments = transcript(50, 600); // a line every 12 s for 10 minutes
  const good = notes(["02:00", "04:00", "08:00"]);

  test("good notes pass", () => {
    expect(notesQualityProblem(good, segments)).toBeNull();
  });

  test("too short: under 60 characters", () => {
    const sized = (length: number) => {
      const head = "## 一句话总结\n";
      const tail = "\n\n## 要点\n- 决定写成文档 [00:12]";
      return head + "决".repeat(length - head.length - tail.length) + tail;
    };
    expect(notesQualityProblem(sized(60), transcript(5, 60))).toBeNull();
    expect(notesQualityProblem(sized(59), transcript(5, 60))).toBe("内容过短");
  });

  test("needs two ## sections: a summary and the key points", () => {
    expect(notesQualityProblem(notes(["02:00", "04:00", "08:00"], { points: "" }), segments)).toBe(
      "缺少多级主题结构",
    );
    expect(
      notesQualityProblem(notes(["02:00", "04:00", "08:00"], { summary: "## 开场" }), segments),
    ).toBe("缺少内容总结");
    expect(
      notesQualityProblem(notes(["02:00", "04:00", "08:00"], { summary: "## 概览" }), segments),
    ).toBeNull();
    expect(
      notesQualityProblem(notes(["02:00", "04:00", "08:00"], { points: "## 细节" }), segments),
    ).toBe("缺少要点");
  });

  test("the number of timestamps grows with the transcript", () => {
    expect(notesQualityProblem(notes(["04:00", "08:00"]), segments)).toBe("缺少可追溯时间戳");
    expect(notesQualityProblem(notes(["01:00", "04:00"]), transcript(20, 300))).toBeNull();
    expect(notesQualityProblem(notes(["04:00"]), transcript(20, 300))).toBe("缺少可追溯时间戳");
    expect(notesQualityProblem(notes(["04:00"]), transcript(5, 300))).toBeNull();
  });

  test("no more timestamps are required than the tier's fewest key points", () => {
    // 45 short lines but under 300 units: the tier asks for 1~3 points, so one timestamp will do.
    const chatter = Array.from({ length: 45 }, (_, i) => ({
      startMs: i * 2000,
      endMs: (i + 1) * 2000,
      text: `好的${i}`,
    }));
    const onePoint = ["## 一句话总结", LEAD, "", "## 要点", `- ${POINTS[0]} [00:10]`].join("\n");
    expect(notesQualityProblem(onePoint, chatter)).toBeNull();
    expect(notesQualityProblem(onePoint, transcript(45, 90))).toBe("缺少可追溯时间戳");
  });

  test("videos of 3 minutes or more must be covered to 65 %", () => {
    // 600 s × 0.65 = 390 s = 06:30
    const everyTen = transcript(60, 600);
    expect(notesQualityProblem(notes(["02:00", "04:00", "06:29"]), everyTen)).toBe(
      "没有覆盖视频后半段",
    );
    expect(notesQualityProblem(notes(["02:00", "04:00", "06:30"]), everyTen)).toBeNull();
    expect(notesQualityProblem(notes(["00:05", "00:10", "00:20"]), transcript(50, 170))).toBeNull();
  });

  test("videos of 10 minutes or more must have a timestamp in the middle third", () => {
    const everyTen = transcript(60, 600); // middle third: [03:20, 06:40)
    expect(notesQualityProblem(notes(["02:00", "06:40", "08:00"]), everyTen)).toBe(
      "没有覆盖视频中段",
    );
    expect(notesQualityProblem(notes(["02:00", "03:20", "08:00"]), everyTen)).toBeNull();
    expect(notesQualityProblem(notes(["02:00", "06:40", "08:00"]), transcript(59, 590))).toBeNull();
  });

  test("a bracketed timestamp must be within 3 s of a line's start", () => {
    expect(notesQualityProblem(notes(["02:00", "04:00", "08:05"]), segments)).toBe(
      "时间戳对不上转录（如 [08:05]）",
    );
    expect(notesQualityProblem(notes(["02:00", "04:00", "08:03"]), segments)).toBeNull();
  });

  test("a bracketed timestamp must not be more than 2 s past the end", () => {
    // The last line starts at 10:00.5 and ends at 10:00.6.
    const tail = [...segments, { startMs: 600_500, endMs: 600_600, text: "最后一句很短" }];
    expect(notesQualityProblem(notes(["02:00", "04:00", "10:03"]), tail)).toBe(
      "时间戳对不上转录（如 [10:03]）",
    );
    expect(notesQualityProblem(notes(["02:00", "04:00", "10:02"]), tail)).toBeNull();
  });

  test("a time in running text is not a link and is not checked", () => {
    const withClock = `${good}\n- 站会固定在 10:30，十分钟内结束 [04:00]`;
    expect(notesQualityProblem(withClock, segments)).toBeNull();
  });

  test("a transcript with bullets in front is not notes", () => {
    const copied = [
      "## 内容总结",
      LEAD + LEAD,
      "## 要点",
      ...segments.slice(0, 10).map((s, i) => `- ${s.text} [0${i}:00]`),
      "- 结尾 [09:00]",
    ].join("\n");
    expect(notesQualityProblem(copied, segments)).toBe("逐字复述转录过多，缺少综合提炼");
  });
});

describe("notesShapeProblems", () => {
  const SHORT: NotesPlan = {
    durationMs: 335_000,
    units: 2190,
    points: { min: 3, max: 5 },
    chapters: null,
    quotes: 2,
    budget: 350,
  };
  const MEDIUM: NotesPlan = {
    durationMs: 1_200_000,
    units: 6000,
    points: { min: 4, max: 6 },
    chapters: { min: 3, max: 4, per: 3 },
    quotes: 2,
    budget: 800,
  };
  const ENGLISH_QUOTE =
    "- 「We stopped holding status meetings and nobody noticed for a whole month」[05:10]";
  const point = (i: number) => `- ${POINTS[i]} [0${i}:00]`;
  /** The notes for a 5-minute interview, with the pieces a test wants swapped in. */
  const short = ({
    lead = LEAD,
    points = [0, 1, 2, 3].map(point),
    quotes = ["- 「会议是用来吵架的，不是用来同步的」[05:10]"],
    extra = [] as string[],
  } = {}) =>
    ["## 一句话总结", lead, "", "## 要点", ...points, "", "## 原话", ...quotes, ...extra].join(
      "\n",
    );

  test("notes within the plan have no problems", () => {
    expect(notesShapeProblems(short(), SHORT)).toEqual([]);
  });

  test("longer than the budget by more than a fifth, measured like the budget", () => {
    // The English quote counts 12 words × 1.5, not 59 letters.
    const quoted = short({ quotes: [ENGLISH_QUOTE] });
    const length = notesLength(quoted);
    const tight = Math.floor(length / 1.3); // over by more than a fifth, under by half
    expect(notesShapeProblems(quoted, { ...SHORT, budget: tight })).toEqual([
      `写了约 ${Math.round(length)} 字，上限 ${tight}`,
    ]);
    expect(notesShapeProblems(quoted, { ...SHORT, budget: Math.ceil(length / 1.2) })).toEqual([]);
  });

  test("more key points than the tier allows", () => {
    expect(notesShapeProblems(short(), { ...SHORT, points: { min: 3, max: 4 } })).toEqual([]);
    expect(notesShapeProblems(short(), { ...SHORT, points: { min: 3, max: 3 } })).toEqual([
      "要点 4 条，上限 3",
    ]);
  });

  test("more bullets in all than points, chapter bullets and quotes together", () => {
    const quotes = [
      "- 「会议是用来吵架的，不是用来同步的」[05:10]",
      "- 「文档写不清楚就是没想清楚」[05:20]",
    ];
    const plan = { ...SHORT, points: { min: 3, max: 4 }, quotes: 1 };
    expect(notesShapeProblems(short({ quotes }), plan)).toEqual(["全文共 6 条，上限 5"]);

    const chapters = (bullets: number) =>
      [1, 2, 3, 4].flatMap((c) => [
        `### [0${c}:00] 第${c}章`,
        ...Array.from(
          { length: bullets },
          (_, b) => `- 第${c}章第${b}条各不相同的内容${c * 31 + b * 7}`,
        ),
      ]);
    const total = (bullets: number) =>
      notesShapeProblems(
        short({ points: [0, 1, 2, 3, 4, 5].map(point), extra: ["## 章节", ...chapters(bullets)] }),
        MEDIUM,
      ).filter((problem) => problem.startsWith("全文共"));
    // 6 points + 4 chapters × 3 + 2 quotes = 20; one quote is written, so 4 × 3 fits and 4 × 4 does not.
    expect(total(3)).toEqual([]);
    expect(total(4)).toEqual(["全文共 23 条，上限 20"]);
  });

  test("more ## sections or ### chapters than the tier has", () => {
    expect(
      notesShapeProblems(short({ extra: ["", "## 背景", "这段访谈录于去年冬天。"] }), SHORT),
    ).toEqual(["用了 4 个 ## 小节，最多 3 个"]);
    const chapter = (c: number) => `### [0${c}:00] 第${c}章`;
    expect(notesShapeProblems(short({ extra: [chapter(1)] }), SHORT)).toEqual([
      "用了 1 个 ### 章节，最多 0 个",
    ]);
    const headed = (count: number) =>
      notesShapeProblems(
        short({ extra: ["## 章节", ...[1, 2, 3, 4, 5].slice(0, count).map(chapter)] }),
        MEDIUM,
      );
    expect(headed(4)).toEqual([]);
    expect(headed(5)).toEqual(["用了 5 个 ### 章节，最多 4 个"]);
  });

  test("more than one bullet over 40 characters, counting English in words", () => {
    const long = (chars: string, n: number) => `- ${chars.repeat(n).slice(0, n * 7)} [01:00]`;
    expect(
      notesShapeProblems(
        short({ points: [long("甲乙丙丁戊己庚", 6), point(1), point(2)], quotes: [ENGLISH_QUOTE] }),
        SHORT,
      ),
    ).toEqual([]);
    expect(
      notesShapeProblems(
        short({ points: [long("甲乙丙丁戊己庚", 6), long("子丑寅卯辰巳午", 7), point(2)] }),
        SHORT,
      ),
    ).toEqual(["有 2 条超过 40 字（最长约 49 字）"]);
  });

  test("a one-line summary that is long, announces the video or carries a timestamp", () => {
    expect(notesShapeProblems(short({ lead: "字".repeat(50) }), SHORT)).toEqual([]);
    expect(notesShapeProblems(short({ lead: "字".repeat(51) }), SHORT)).toEqual([
      "一句话总结写了约 51 字，上限 40",
    ]);
    expect(notesShapeProblems(short({ lead: "本视频介绍远程团队怎样协作。" }), SHORT)).toEqual([
      "一句话总结以「本视频」开头，应直接说结论",
    ]);
    expect(notesShapeProblems(short({ lead: `${LEAD} [00:40]` }), SHORT)).toEqual([
      "一句话总结带了时间戳",
    ]);
  });

  test("more than one bullet retelling who said what", () => {
    const told = ["- 他提到决定都写成文档 [00:40]", "- 主持人问跨时区怎么协作 [01:52]"];
    expect(
      notesShapeProblems(short({ points: [told[0] ?? "", point(1), point(2)] }), SHORT),
    ).toEqual([]);
    expect(notesShapeProblems(short({ points: [...told, point(2)] }), SHORT)).toEqual([
      "有 2 条以「他」这类转述词开头",
    ]);
  });

  test("two bullets saying the same thing", () => {
    const twice = [point(0), "- 每个决定写成一页文档，用评论区讨论来代替开会 [00:41]", point(1)];
    const problems = notesShapeProblems(short({ points: twice }), SHORT);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith("有 1 对条目意思重复（如「每个决定写成一页文档，评…」");
    expect(problems[0]).toContain("相似度 0.73");
  });

  test("a table needs 3 data rows and at most 4 columns", () => {
    const table = (rows: number, columns: number) => [
      "",
      `| ${Array.from({ length: columns }, (_, c) => `列${c}`).join(" | ")} |`,
      `|${" --- |".repeat(columns)}`,
      ...Array.from(
        { length: rows },
        (_, r) => `| ${Array.from({ length: columns }, (_, c) => `${r}${c}`).join(" | ")} |`,
      ),
    ];
    expect(notesShapeProblems(short({ extra: table(3, 4) }), SHORT)).toEqual([]);
    expect(notesShapeProblems(short({ extra: table(2, 4) }), SHORT)).toEqual([
      "表格只有 2 行数据，不到 3 行应改用要点",
    ]);
    expect(notesShapeProblems(short({ extra: table(3, 5) }), SHORT)).toEqual([
      "表格有 5 列，最多 4 列",
    ]);
  });
});

describe("length and transcript rendering", () => {
  test("notes are measured like the budget: no timestamps, marks or punctuation, English by word", () => {
    // 要点 2 + 结论一 3 + 用 1 + Claude 1.5 + a 1.5 + b 1.5
    expect(
      notesLength("## 要点\n\n- **结论一**，用 Claude [01:05]\n\n| a | b |\n| --- | --- |"),
    ).toBe(10.5);
  });

  test("[HH:MM:SS] lines, whitespace collapsed, empty lines dropped, in time order", () => {
    const clean = cleanSegments([
      { startMs: 3_725_000, endMs: 3_726_000, text: "  later\n text " },
      { startMs: 5_000, endMs: 6_000, text: "first" },
      { startMs: 7_000, endMs: 8_000, text: "   " },
    ]);
    expect(renderTranscript(clean)).toBe("[00:00:05] first\n[01:02:05] later text");
  });

  test("timestamps are read in every form the notes use", () => {
    expect(notesTimestamps("a [01:05] b 1:02:03 c [12:00:00]")).toEqual([65, 3723, 43_200]);
  });
});

describe("writeNotes", () => {
  // transcript(50, 600): 1250 units over 10 minutes, so 3~5 points, 2 quotes, 310 characters.
  const good = notes(["02:00", "04:00", "08:00"]);
  /** Passes the quality gate, but 8 key points where 5 are allowed. */
  const verbose = notes(["02:00", "04:00", "08:00", "01:00", "03:00", "05:00", "06:00", "07:00"]);
  const credentials: Credentials = {
    provider: "openai_compatible",
    baseUrl: "https://llm.example.com/v1/",
    model: "deepseek-chat",
    apiKey: "sk-test",
  };

  /** Streams each answer as server-sent events, a few characters per event. */
  /** A number answers with that HTTP status instead. */
  function chat(...answers: (string | number)[]) {
    const prompts: string[] = [];
    const systems: string[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://llm.example.com/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      systems.push(body.messages[0].content);
      prompts.push(body.messages.at(-1).content);
      const answer = answers[Math.min(prompts.length, answers.length) - 1] ?? "";
      if (typeof answer === "number") return new Response("{}", { status: answer });
      const events = (answer.match(/[\s\S]{1,7}/g) ?? []).map(
        (piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
      );
      return new Response(`${events.join("")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, prompts, systems };
  }

  const run = (
    fetch: typeof globalThis.fetch,
    segments = transcript(50, 600),
    signal = new AbortController().signal,
  ) =>
    writeNotes(
      { fetch, userAgent: "test", concurrency: 2 },
      { title: "测试视频", platform: "upload", sourceUrl: null, segments },
      credentials,
      signal,
      () => {},
    );

  test("the prompt: title, duration, transcript, the tier's format, the budget last", async () => {
    const { fetch, prompts, systems } = chat(good);
    expect(await run(fetch)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(prompts).toHaveLength(1);
    const user = prompts[0] ?? "";
    const order = [
      "标题：测试视频",
      "时长：10 分钟",
      "<transcript>\n[00:00:00] 第0句",
      "</transcript>",
    ]
      .concat(["## 一句话总结", "- 3~5 条"])
      .map((part) => user.indexOf(part));
    expect(order.every((at, i) => at >= 0 && at > (order[i - 1] ?? -1))).toBe(true);
    expect(user).not.toContain("## 章节");
    expect(user).toContain("最多 2 条");
    expect(user).toEndWith("全文至多 310 字（时间戳和 Markdown 符号不算）。宁可少写，不要凑数。");
    expect(systems[0]).toContain("格式示例，内容与本视频无关");
  });

  test("a 45-minute video is asked for 5~7 points, 4~6 chapters and 3 quotes", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短");
    await run(fetch, transcript(200, 2700)).catch(() => {});
    const user = prompts[0] ?? "";
    expect(user).toContain("时长：45 分钟");
    expect(user).toContain("- 5~7 条");
    expect(user).toContain("每章 1~2 条");
    expect(user).toContain("共 4~6 章");
    expect(user).toContain("最多 3 条");
    expect(user).toContain("全文至多 1250 字");
  });

  test("notes failing the gate are retried once, naming the problem", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短", good);
    expect(await run(fetch)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("上次结果不合格（内容过短）");
  });

  test("notes failing twice are never returned", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短");
    await expect(run(fetch)).rejects.toMatchObject({
      code: "llm_failed",
      detail: "AI 返回的笔记质量未达标：内容过短",
    });
    expect(prompts).toHaveLength(2);
  });

  test("overrunning notes are compressed from the notes alone, with what was measured", async () => {
    const { fetch, prompts, systems } = chat(verbose, good);
    expect(await run(fetch)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(prompts).toHaveLength(2);
    expect(systems[1]).toBe(systems[0] ?? "");
    expect(prompts[1]).toContain(verbose);
    expect(prompts[1]).toContain("- 要点 8 条，上限 5");
    expect(prompts[1]).toContain("全文至多 310 字");
    expect(prompts[1]).not.toContain("第0句讲的是");
  });

  test("a compression that breaks a timestamp is not used", async () => {
    const { fetch } = chat(verbose, notes(["02:00", "04:00", "08:05"]));
    expect(await run(fetch)).toEqual({ markdown: verbose, model: "deepseek-chat" });
  });

  test("a compression with as many problems is used only when shorter", async () => {
    // Six points: one problem (要点 6 条，上限 5) either way.
    const six = notes(["02:00", "04:00", "08:00", "01:00", "03:00", "05:00"]);
    const sixShorter = six.replace(POINTS[0] ?? "", "决定写成文档");
    const sixLonger = six.replace(POINTS[0] ?? "", `${POINTS[0]}，例外情况再开会`);
    expect((await run(chat(six, sixShorter).fetch)).markdown).toBe(sixShorter);
    expect((await run(chat(six, sixLonger).fetch)).markdown).toBe(six);
    expect((await run(chat(six, verbose).fetch)).markdown).toBe(six);
  });

  test("a compression that fails keeps the notes that passed the gate", async () => {
    const { fetch, prompts } = chat(verbose, 500);
    expect(await run(fetch)).toEqual({ markdown: verbose, model: "deepseek-chat" });
    expect(prompts).toHaveLength(3); // the chat client retries a 500 once
  });

  test("a job cancelled during compression is still cancelled", async () => {
    const controller = new AbortController();
    const { fetch } = chat(verbose, 500);
    const cancelling = (async (input: string | URL, init?: RequestInit) => {
      const response = await fetch(input, init);
      if (response.status === 500) controller.abort();
      return response;
    }) as unknown as typeof globalThis.fetch;
    await expect(run(cancelling, undefined, controller.signal)).rejects.toMatchObject({
      code: "canceled",
    });
  });

  test("never more than three requests for the write-up", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短", verbose, verbose);
    expect(await run(fetch)).toEqual({ markdown: verbose, model: "deepseek-chat" });
    expect(prompts).toHaveLength(3);
  });
});
