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

/** The 5:35 interview behind SAMPLE: a line every 1.85 s, 11 units each, 1991 units in all. */
const interview = (): SegmentInput[] =>
  Array.from({ length: 181 }, (_, i) => ({
    startMs: Math.round((i * 335_000) / 181),
    endMs: Math.round(((i + 1) * 335_000) / 181),
    text: "这一句讲的是补习和升学",
  }));

const TITLE = "小时候妈妈逼我上的补习班，后来都有用吗？ #成长 #教育";

/** The notes the user wrote by hand for that interview: what a passing note looks like. */
const SAMPLE = `## 一句话总结
妈妈早年硬安排的补习和乐器后来都派上了用场；但她真正主动去学，是看到同学报班、想考名校初中之后。

## 要点
- **硬塞的班会被应付**：三年级下她嫌班太多、羡慕同学去玩，学得敷衍，成绩下滑 [00:34]
- **妈妈没硬逼，干脆全撤**：她因此自由了一段时间 [01:10]
- **转折来自同龄人**：同学为考名校附属初中纷纷报班，她第一次有了升学焦虑，主动要求补课 [01:35]
- **妈妈换了做法**：先问清弱项（几何还是代数）、想上大班还是小班，再定班，她顺利考上 [02:24]
- **早年学的都反哺了她**：英语帮助最大；学过琵琶、中阮，现在学吉他上手很快 [03:04]

## 经过
- **一到三年级：照妈妈安排** [00:10]
  - 报了奥数、英语、语文，也学画画和音乐 [00:16]
  - 年纪小没有主见，爸妈安排什么就做什么 [00:26]
- **三年级下：抵触、撤班** [00:34]
  - 想放学轻松、周末出去玩，上课开始敷衍，被老师骂 [01:00]
  - 妈妈觉得费钱费时，赌气把班都撤了 [01:17]
- **四五年级：自己想学** [01:35]
  - 当地最好高中的附属民办初中，要考试才能进 [01:40]
  - 数学本来一般，和同学差距拉开，离好学校越来越远 [01:50]
  - 主动提出报班，妈妈细问后才定，后来考上 [02:17]
- **回头看** [02:50]
  - 观念的转变，多来自和同龄人的对比 [03:45]
  - 她自认要强，一直觉得自己该上好初中、好大学 [04:17]
  - 妈妈从「规划权抓在自己手里」，变成「她提需求、妈妈对接资源」 [05:06]`;

/** What the 350-character rules produced for the same interview: telegrams, a quote, no story. */
const TELEGRAM = [
  "## 一句话总结",
  "妈妈逼我上的补习班后来都有用",
  "",
  "## 要点",
  "- 她主动想考，问完几何代数和大班小班后考上了 [03:00]",
  "- 三年级下嫌班多学得敷衍，妈妈干脆全撤 [00:34]",
  "- 同学报班考名校初中，她有了升学焦虑 [01:35]",
  "- 英语帮助最大，琵琶中阮让吉他上手快 [03:04]",
  "- 一到三年级照妈妈安排上奥数英语语文 [00:10]",
  "",
  "## 原话",
  "- 「我一直觉得我就应该上好的初中、好的大学」[04:17]",
].join("\n");

const LEAD = "远程团队靠书面决策协作，会议只用来解决分歧。";
const POINTS: [string, string][] = [
  ["决定写成文档", "每个决定写成一页文档，评论区讨论代替开会"],
  ["压缩重叠时间", "跨时区团队把重叠工作时间压到每天两小时"],
  ["新人先读文档", "新人入职第一周只读文档，不安排任何会议"],
  ["季度线下聚会", "每季度见一次面，预算按人头固定拨付"],
  ["周报只写阻塞", "周报只写阻塞和求助，进度看看板就够了"],
  ["招聘先看写作", "招聘优先看写作样本，面试只占一半权重"],
  ["工具只留三样", "只保留文档、看板和即时消息三样工具"],
  ["薪资分城市", "薪资按城市分三档，搬家后下个季度调整"],
];
const point = (i: number, stamp: string) => {
  const [bold, text] = POINTS[i % POINTS.length] ?? ["", ""];
  return `- **${bold}**：${text} [${stamp}]`;
};

/** Notes in the prompt's shape: a summary, a key point per timestamp, and a short 经过. */
function notes(
  stamps: string[],
  { summary = "## 一句话总结", points = "## 要点", story = "## 经过", lead = LEAD } = {},
) {
  return [
    summary,
    lead,
    "",
    ...(points ? [points] : []),
    ...stamps.map((stamp, i) => point(i, stamp)),
    ...(story ? ["", story, "- **全程回顾**", "  - 这些做法都来自团队踩过的坑"] : []),
  ].join("\n");
}

describe("notesPlan", () => {
  /** One segment of `chars` Han characters lasting `ms`. */
  const plan = (ms: number, chars: number, text = "字".repeat(chars)) =>
    notesPlan([{ startMs: 0, endMs: ms, text }]);
  const MIN = 60_000;

  test("tiers by duration, boundaries included in the shorter tier", () => {
    expect(plan(10 * MIN, 2000)).toMatchObject({
      points: { min: 3, max: 5 },
      stages: { min: 2, max: 4, bullets: { min: 2, max: 3 } },
    });
    expect(plan(10 * MIN + 1, 2000)).toMatchObject({
      points: { min: 4, max: 6 },
      stages: { min: 3, max: 6, bullets: { min: 2, max: 4 } },
    });
    expect(plan(30 * MIN, 2000).stages).toEqual({ min: 3, max: 6, bullets: { min: 2, max: 4 } });
    expect(plan(30 * MIN + 1, 2000)).toMatchObject({
      points: { min: 5, max: 7 },
      stages: { min: 4, max: 4, bullets: { min: 2, max: 4 } },
    });
    expect(plan(90 * MIN, 2000).stages).toEqual({ min: 8, max: 10, bullets: { min: 2, max: 4 } });
    expect(plan(90 * MIN + 1, 2000)).toMatchObject({
      points: { min: 5, max: 8 },
      stages: { min: 10, max: 14, bullets: { min: 2, max: 3 } },
    });
  });

  test("an hour-scale video gets about one stage per 8 minutes", () => {
    expect(plan(45 * MIN, 2000).stages).toMatchObject({ min: 4, max: 6 });
    expect(plan(60 * MIN, 2000).stages).toMatchObject({ min: 6, max: 8 });
  });

  test("under 300 units: 1~3 points and no stages, whatever the duration", () => {
    expect(plan(30 * MIN, 299)).toEqual({
      durationMs: 30 * MIN,
      units: 299,
      points: { min: 1, max: 3 },
      stages: null,
      budget: 110,
    });
    expect(plan(30 * MIN, 300).points).toEqual({ min: 4, max: 6 });
  });

  test("the budget is 30 % of the transcript in tens, held within what the structure holds", () => {
    // ≤10 minutes: 60 + 3×50 + 2×(14 + 2×35) = 378 at least, 60 + 5×50 + 4×(14 + 3×35) = 786 at most.
    expect(plan(335_000, 2002).budget).toBe(600);
    expect(plan(5 * MIN, 1500).budget).toBe(450);
    expect(plan(5 * MIN, 1520).budget).toBe(460);
    expect(plan(5 * MIN, 1000).budget).toBe(380);
    expect(plan(5 * MIN, 5000).budget).toBe(790);
    // 10~30 minutes: the floor 512 rounds up to 520, the cap 1284 to the nearest ten.
    expect(plan(20 * MIN, 1000).budget).toBe(520);
    expect(plan(20 * MIN, 10_000).budget).toBe(1280);
    // A sparse 40-minute lecture still gets room for 5 points and 4 stages: 646 → 650.
    expect(plan(40 * MIN, 1000).budget).toBe(650);
    expect(plan(60 * MIN, 10_000).budget).toBe(1640);
    expect(plan(120 * MIN, 10_000).budget).toBe(2130);
  });

  test("English is counted in words, 1.5 units each", () => {
    expect(plan(5 * MIN, 0, "word ".repeat(1500)).budget).toBe(680);
    expect(plan(5 * MIN, 1500).budget).toBe(450);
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

  test("the hand-written sample passes", () => {
    expect(notesQualityProblem(SAMPLE, interview())).toBeNull();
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
    const stamps = ["02:00", "04:00", "08:00"];
    expect(notesQualityProblem(notes(stamps, { points: "", story: "" }), segments)).toBe(
      "缺少多级主题结构",
    );
    expect(notesQualityProblem(notes(stamps, { summary: "## 开场" }), segments)).toBe(
      "缺少内容总结",
    );
    expect(notesQualityProblem(notes(stamps, { summary: "## 概览" }), segments)).toBeNull();
    expect(notesQualityProblem(notes(stamps, { points: "## 细节" }), segments)).toBe("缺少要点");
  });

  test("a tier with stages needs 经过 or 章节", () => {
    const stamps = ["02:00", "04:00", "08:00"];
    expect(notesQualityProblem(notes(stamps, { story: "" }), segments)).toBe("缺少经过/章节");
    expect(notesQualityProblem(notes(stamps, { story: "## 章节" }), segments)).toBeNull();
    expect(notesQualityProblem(TELEGRAM, interview())).toBe("缺少经过/章节");
    // Under 300 units there is no story to tell.
    expect(notesQualityProblem(notes(["00:12"], { story: "" }), transcript(5, 60))).toBeNull();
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
    expect(notesQualityProblem(notes(["00:10"]), chatter)).toBeNull();
    expect(notesQualityProblem(notes(["00:10"]), transcript(45, 90))).toBe("缺少可追溯时间戳");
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
      "## 经过",
      "- 结尾 [09:00]",
    ].join("\n");
    expect(notesQualityProblem(copied, segments)).toBe("逐字复述转录过多，缺少综合提炼");
  });
});

describe("notesShapeProblems", () => {
  const PLAN: NotesPlan = {
    durationMs: 335_000,
    units: 1991,
    points: { min: 3, max: 5 },
    stages: { min: 2, max: 4, bullets: { min: 2, max: 3 } },
    budget: 600,
  };
  /** SAMPLE with some lines swapped out; a missing line is a mistake in the test. */
  const swap = (...pairs: [string, string][]) =>
    pairs.reduce((markdown, [from, to]) => {
      if (!markdown.includes(from)) throw new Error(`not in SAMPLE: ${from}`);
      return markdown.replace(from, to);
    }, SAMPLE);
  const shape = (markdown: string, plan = PLAN, title = TITLE) =>
    notesShapeProblems(markdown, plan, title);

  test("the hand-written sample has no problems", () => {
    expect(shape(SAMPLE)).toEqual([]);
    expect(notesPlan(interview()).budget).toBe(600);
    expect(shape(SAMPLE, notesPlan(interview()))).toEqual([]);
  });

  test("longer than the budget by more than a fifth, measured like the budget", () => {
    const length = notesLength(SAMPLE);
    const tight = Math.floor(length / 1.3); // over by more than a fifth, under by half
    expect(shape(SAMPLE, { ...PLAN, budget: tight })).toEqual([
      `写了约 ${Math.round(length)} 字，上限 ${tight}`,
    ]);
    expect(shape(SAMPLE, { ...PLAN, budget: Math.ceil(length / 1.2) })).toEqual([]);
  });

  test("more key points, stages or bullets in a stage than the tier allows", () => {
    expect(shape(SAMPLE, { ...PLAN, points: { min: 3, max: 4 } })).toEqual(["要点 5 条，上限 4"]);
    const stages = (max: number, bullets: number) => ({
      ...PLAN,
      stages: { min: 2, max, bullets: { min: 2, max: bullets } },
    });
    expect(shape(SAMPLE, stages(3, 3))).toEqual(["经过 4 段，上限 3"]);
    expect(shape(swap(["## 经过", "## 章节"]), stages(3, 3))).toEqual(["章节 4 段，上限 3"]);
    expect(shape(SAMPLE, stages(4, 2))).toEqual([
      "有 2 段超过 2 条（如「四五年级：自己想学」写了 3 条）",
    ]);
  });

  test("more than three ## sections, or any ### heading", () => {
    expect(shape(`${SAMPLE}\n\n## 原话\n- 「妈妈不再替我做决定了」[05:06]`)).toEqual([
      "用了 4 个 ## 小节，最多 3 个",
    ]);
    expect(shape(`${SAMPLE}\n### 小结`)).toEqual(["用了 1 个 ### 标题，阶段应写成加粗的一级列表"]);
  });

  test("more than one key point over 60, or stage bullet over 45", () => {
    const point1 =
      "- **硬塞的班会被应付**：三年级下她嫌班太多、羡慕同学去玩，学得敷衍，成绩下滑 [00:34]";
    const point2 = "- **妈妈没硬逼，干脆全撤**：她因此自由了一段时间 [01:10]";
    const long1 =
      "- **硬塞的班会被应付**：三年级下她嫌班太多、羡慕同学放学就能去玩，上课走神、写作业拖拉，" +
      "被老师打电话告状好几次，期末成绩从班级前几名一路下滑到中游 [00:34]"; // 64
    const long2 =
      "- **妈妈没硬逼，干脆全撤**：妈妈看她实在不情愿，也没有再坚持，把奥数、英语、语文、画画和音乐的班" +
      "一口气全撤了，她因此自由了差不多整整一个学期的时间 [01:10]"; // 62
    expect(shape(swap([point1, long1]))).toEqual([]);
    expect(shape(swap([point1, long1], [point2, long2]))).toEqual([
      "有 2 条要点超过 60 字（最长约 64 字，每条应不超过 50 字）",
    ]);

    const bullet1 = "报了奥数、英语、语文，也学画画和音乐";
    const bullet2 = "年纪小没有主见，爸妈安排什么就做什么";
    const longBullet1 = `${bullet1}，周一到周日几乎每天都排满，连寒暑假都在上课，一年下来几乎没有休息过一天`; // 48
    const longBullet2 = `${bullet2}，从来没想过自己喜不喜欢、有没有用、值不值得，也从来不敢跟妈妈提一句反对意见`; // 51
    expect(shape(swap([bullet1, longBullet1]))).toEqual([]);
    expect(shape(swap([bullet1, longBullet1], [bullet2, longBullet2]))).toEqual([
      "有 2 条经过超过 45 字（最长约 51 字，每条应不超过 35 字）",
    ]);
  });

  test("a one-line summary that is long, announces the video or carries a timestamp", () => {
    const lead = SAMPLE.split("\n")[1] ?? "";
    expect(shape(swap([lead, "字".repeat(70)]))).toEqual([]);
    expect(shape(swap([lead, "字".repeat(71)]))).toEqual(["一句话总结写了约 71 字，上限 60"]);
    expect(shape(swap([lead, "本视频聊的是一位学生的升学经历。"]))).toEqual([
      "一句话总结以「本视频」开头，应直接说结论",
    ]);
    expect(shape(swap([lead, `${lead} [00:10]`]))).toEqual(["一句话总结带了时间戳"]);
  });

  test("a one-line summary that restates the title, topic tags aside", () => {
    const lead = SAMPLE.split("\n")[1] ?? "";
    const echo = shape(swap([lead, "小时候妈妈逼我上的补习班，后来都有用"]));
    expect(echo).toHaveLength(1);
    expect(echo[0]).toMatch(/^一句话总结只是复述标题（相似度 0\.\d\d）$/);
    // 10 of the title's 17 bigrams: 0.59 against the title, 0.48 if its tags were counted.
    expect(shape(swap([lead, "小时候妈妈逼我上的补习"]))).toEqual([
      "一句话总结只是复述标题（相似度 0.59）",
    ]);
  });

  test("more than half the key points without a bold opening", () => {
    const plain = (bold: string) => [`- **${bold}**：`, `- ${bold}：`] as [string, string];
    expect(shape(swap(plain("硬塞的班会被应付"), plain("转折来自同龄人")))).toEqual([]);
    expect(
      shape(swap(plain("硬塞的班会被应付"), plain("转折来自同龄人"), plain("妈妈换了做法"))),
    ).toEqual(["要点缺少加粗开头（5 条里 3 条没有）"]);
  });

  test("more than one bullet retelling who said what", () => {
    const told = swap(
      ["观念的转变，多来自和同龄人的对比", "主持人问她观念从哪里来"],
      ["她自认要强", "她提到自己一直要强"],
    );
    expect(shape(told)).toEqual(["有 2 条以「主持人问」这类转述词开头"]);
  });

  test("bullets about her story may start with her", () => {
    expect(shape(swap(["观念的转变，多来自和同龄人的对比", "她发现观念多来自同龄人对比"]))).toEqual(
      [],
    );
  });

  test("two bullets saying the same thing", () => {
    const bullet = "  - 妈妈觉得费钱费时，赌气把班都撤了 [01:17]";
    const twice = swap([bullet, `${bullet}\n  - 妈妈觉得费钱又费时，赌气把班都撤了 [01:17]`]);
    const problems = shape(twice);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith("有 1 对条目意思重复（如「妈妈觉得费钱费时，赌气把…」");
    expect(problems[0]).toContain("相似度 0.81");
  });

  test("a table needs 3 data rows and at most 4 columns", () => {
    const table = (rows: number, columns: number) =>
      [
        "",
        `| ${Array.from({ length: columns }, (_, c) => `列${c}`).join(" | ")} |`,
        `|${" --- |".repeat(columns)}`,
        ...Array.from(
          { length: rows },
          (_, r) => `| ${Array.from({ length: columns }, (_, c) => `${r}${c}`).join(" | ")} |`,
        ),
      ].join("\n");
    expect(shape(SAMPLE + table(3, 4))).toEqual([]);
    expect(shape(SAMPLE + table(2, 4))).toEqual(["表格只有 2 行数据，不到 3 行应改用列表"]);
    expect(shape(SAMPLE + table(3, 5))).toEqual(["表格有 5 列，最多 4 列"]);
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
  // transcript(50, 600): 1250 units over 10 minutes, so 3~5 points, 2~4 stages, 380 characters.
  const good = notes(["02:00", "04:00", "08:00"]);
  /** Passes the quality gate, but 8 key points where 5 are allowed. */
  const verbose = notes(["02:00", "04:00", "08:00", "01:00", "03:00", "05:00", "06:00", "07:00"]);
  const credentials: Credentials = {
    provider: "openai_compatible",
    baseUrl: "https://llm.example.com/v1/",
    model: "deepseek-chat",
    apiKey: "sk-test",
  };

  /**
   * Streams each answer as server-sent events, one network chunk per 7 characters; a number
   * answers with that HTTP status instead, a function picks the answer from the prompt.
   */
  function chat(...answers: (string | number | ((prompt: string) => string))[]) {
    const prompts: string[] = [];
    const systems: string[] = [];
    const encoder = new TextEncoder();
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://llm.example.com/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      systems.push(body.messages[0].content);
      prompts.push(body.messages.at(-1).content);
      const scripted = answers[Math.min(prompts.length, answers.length) - 1] ?? "";
      const answer =
        typeof scripted === "function" ? scripted(body.messages.at(-1).content) : scripted;
      if (typeof answer === "number") return new Response("{}", { status: answer });
      const events = [
        ...(answer.match(/[\s\S]{1,7}/g) ?? []).map(
          (piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
        ),
        "data: [DONE]\n\n",
      ];
      const stream = new ReadableStream({
        start(controller) {
          for (const event of events) controller.enqueue(encoder.encode(event));
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, prompts, systems };
  }

  const run = (
    fetch: typeof globalThis.fetch,
    {
      segments = transcript(50, 600),
      title = "测试视频",
      signal = new AbortController().signal,
      onProgress = (_percent: number) => {},
      onDraft = undefined as ((draft: string) => void) | undefined,
    } = {},
  ) =>
    writeNotes(
      { fetch, userAgent: "test", concurrency: 2 },
      { title, platform: "upload", sourceUrl: null, segments },
      credentials,
      signal,
      onProgress,
      onDraft,
    );

  /** Every draft and progress report of one run, in the order they came. */
  function watch() {
    const drafts: string[] = [];
    const progress: number[] = [];
    const events: ({ draft: string } | { progress: number })[] = [];
    return {
      drafts,
      progress,
      events,
      onDraft: (draft: string) => {
        drafts.push(draft);
        events.push({ draft });
      },
      onProgress: (percent: number) => {
        progress.push(percent);
        events.push({ progress: percent });
      },
    };
  }

  /** Each draft extends the one before it. */
  const growing = (drafts: readonly string[]) =>
    drafts.every((draft, i) => i === 0 || draft.startsWith(drafts[i - 1] ?? "\0"));

  test("the hand-written sample is saved as it is, after one request", async () => {
    const { fetch, prompts } = chat(SAMPLE);
    expect(await run(fetch, { segments: interview(), title: TITLE })).toEqual({
      markdown: SAMPLE,
      model: "deepseek-chat",
    });
    expect(prompts).toHaveLength(1);
  });

  test("telegram-style notes without 经过 are written again", async () => {
    const { fetch, prompts } = chat(TELEGRAM, SAMPLE);
    expect(await run(fetch, { segments: interview(), title: TITLE })).toEqual({
      markdown: SAMPLE,
      model: "deepseek-chat",
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("上次结果不合格（缺少经过/章节）");
  });

  test("the prompt: title, duration, transcript, the tier's format, the budget last", async () => {
    const { fetch, prompts, systems } = chat(good);
    expect(await run(fetch)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(prompts).toHaveLength(1);
    const user = prompts[0] ?? "";
    const system = systems[0] ?? "";
    const order = [
      "标题：测试视频",
      "时长：10 分钟",
      "<transcript>\n[00:00:00] 第0句",
      "</transcript>",
      "## 一句话总结",
      "（3~5 条，按在视频里出现的先后排",
      "## 经过",
      "（共 2~4 段，每段 2~3 条",
    ].map((part) => user.indexOf(part));
    expect(order.every((at, i) => at >= 0 && at > (order[i - 1] ?? -1))).toBe(true);
    expect(user).toEndWith(
      "全文至多 380 字（时间戳和 Markdown 符号不算）。宁可少写几条，也不要凑数。",
    );
    expect(system).toContain("格式示例，内容与本视频无关");
    expect(system).toContain("要点和经过都按视频里的先后顺序排");
    expect(system).toContain("宁可写清楚因果，也不要压成电报体");
    for (const old of ["原话", "按重要性"]) expect(system + user).not.toContain(old);
  });

  test("a 45-minute video is asked for 5~7 points and 4~6 stages of 2~4 bullets", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短");
    await run(fetch, { segments: transcript(200, 2700) }).catch(() => {});
    const user = prompts[0] ?? "";
    expect(user).toContain("时长：45 分钟");
    expect(user).toContain("（5~7 条");
    expect(user).toContain("（共 4~6 段，每段 2~4 条");
    expect(user).toContain("全文至多 1330 字");
  });

  test("a transcript under 300 units is asked for 1~3 points and no 经过", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短");
    await run(fetch, { segments: transcript(5, 60) }).catch(() => {});
    const user = prompts[0] ?? "";
    expect(user).toContain("（1~3 条");
    expect(user).not.toContain("## 经过");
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
    expect(prompts[1]).toContain("全文至多 380 字");
    expect(prompts[1]).not.toContain("第0句讲的是");
  });

  test("a summary restating the video's title is sent back to be rewritten", async () => {
    const { fetch, prompts } = chat(good);
    await run(fetch, { title: `${LEAD} #远程办公` });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("- 一句话总结只是复述标题（相似度 1.00）");
  });

  test("a compression that breaks a timestamp is not used", async () => {
    const { fetch } = chat(verbose, notes(["02:00", "04:00", "08:05"]));
    expect(await run(fetch)).toEqual({ markdown: verbose, model: "deepseek-chat" });
  });

  test("a compression with as many problems is used only when shorter", async () => {
    // Six points: one problem (要点 6 条，上限 5) either way.
    const six = notes(["02:00", "04:00", "08:00", "01:00", "03:00", "05:00"]);
    const [, first] = POINTS[0] ?? ["", ""];
    const sixShorter = six.replace(first, "决定都写成文档");
    const sixLonger = six.replace(first, `${first}，例外情况再开会`);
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
    await expect(run(cancelling, { signal: controller.signal })).rejects.toMatchObject({
      code: "canceled",
    });
  });

  test("never more than three requests for the write-up", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短", verbose, verbose);
    expect(await run(fetch)).toEqual({ markdown: verbose, model: "deepseek-chat" });
    expect(prompts).toHaveLength(3);
  });

  test("the draft is the whole write-up so far, ending with the notes", async () => {
    const seen = watch();
    const { fetch } = chat(good);
    expect(await run(fetch, seen)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(seen.drafts.length).toBeGreaterThan(10);
    expect(growing(seen.drafts)).toBe(true);
    expect(seen.drafts.at(-1)).toBe(good);
  });

  test("a rewrite after the gate starts the draft over", async () => {
    const short = "## 内容总结\n太短";
    const seen = watch();
    await run(chat(short, good).fetch, seen);
    const first = seen.drafts.findIndex((draft) => !short.startsWith(draft));
    expect(first).toBeGreaterThan(0);
    expect(growing(seen.drafts.slice(0, first))).toBe(true);
    expect(growing(seen.drafts.slice(first))).toBe(true);
    expect(good.startsWith(seen.drafts[first] ?? "\0")).toBe(true);
    expect(seen.drafts.at(-1)).toBe(good);
  });

  test("a compression moves progress but never the draft", async () => {
    const seen = watch();
    expect(await run(chat(verbose, good).fetch, seen)).toEqual({
      markdown: good,
      model: "deepseek-chat",
    });
    expect(seen.drafts.at(-1)).toBe(verbose);
    // After the last draft and its own progress report: the compression's.
    const lastDraft = seen.events.findLastIndex((event) => "draft" in event);
    const after = seen.events
      .slice(lastDraft + 2)
      .map((event) => ("progress" in event ? event.progress : -1));
    expect(after.slice(0, -1).length).toBeGreaterThan(1);
    expect(after.slice(0, -1).every((percent) => percent >= 90 && percent < 100)).toBe(true);
    expect(after.at(-1)).toBe(100);
  });

  test("progress: 0 while the model thinks, then 5~90 growing with what is written", async () => {
    const seen = watch();
    await run(chat(good).fetch, seen);
    expect(seen.progress[0]).toBe(0);
    expect(seen.progress.at(-1)).toBe(100);
    const writing = seen.progress.slice(1, -1);
    expect(writing.length).toBe(seen.drafts.length);
    // A half-written timestamp counts as digits until it closes, so single steps may dip a little;
    // the platform adapter only passes on rises.
    expect(writing.every((percent) => percent >= 5 && percent < 90)).toBe(true);
    expect((writing.at(-1) ?? 0) - (writing[0] ?? 0)).toBeGreaterThan(20);
  });

  test("a long transcript: outlines take progress to 60 unseen, the write-up goes on from there", async () => {
    // 600 lines over an hour: about 24 000 characters rendered, so it is read in chunks first.
    const segments = transcript(600, 3600);
    const outline = (prompt: string) => {
      const stamps = [...prompt.matchAll(/\[(\d{2}:\d{2}:\d{2})\]/g)].map((m) => m[1]);
      const [first, last] = [stamps[0], stamps.at(-1)];
      return `- 先讲背景和方法 [${first}]\n- 结尾的结论 [${last}]\n${"补充说明".repeat(20)}`;
    };
    const writeUp = notes(["00:30:00", "00:45:00"]);
    const seen = watch();
    const { fetch, prompts } = chat((prompt) =>
      prompt.startsWith("视频标题") ? outline(prompt) : writeUp,
    );
    await run(fetch, { segments, ...seen }).catch(() => {});
    const outlines = prompts.filter((prompt) => prompt.startsWith("视频标题")).length;
    expect(outlines).toBeGreaterThan(1);
    const reading = seen.progress.slice(1, outlines + 1);
    expect(reading.at(-1)).toBe(60);
    expect(reading.every((percent, i) => percent > (reading[i - 1] ?? 0) && percent <= 60)).toBe(
      true,
    );
    expect(seen.events.findIndex((event) => "draft" in event)).toBeGreaterThan(outlines);
    expect(seen.drafts.every((draft) => writeUp.startsWith(draft))).toBe(true);
    const writing = seen.progress.slice(outlines + 1);
    expect(writing.length).toBeGreaterThan(1);
    expect(writing.every((percent) => percent >= 60 && percent < 90)).toBe(true);
  });
});
