import { expect, test } from "bun:test";
import { linkTimestamps, renderExport } from "./exports";

const segments = [
  { index: 0, startMs: 0, endMs: 1_500, text: "你好" },
  { index: 1, startMs: 3_723_004, endMs: 3_725_000, text: "later" },
];
const input = {
  title: "标题",
  platform: "bilibili" as const,
  sourceUrl: "https://www.bilibili.com/video/BV1xx",
  segments,
  notesMarkdown: "## 概要\n\n要点 [01:05]，已链接 [00:02](https://x.test)",
};

test("srt and vtt cues use their own millisecond separators", () => {
  expect(renderExport("srt", input).body).toBe(
    "1\n00:00:00,000 --> 00:00:01,500\n你好\n\n2\n01:02:03,004 --> 01:02:05,000\nlater\n",
  );
  const vtt = renderExport("vtt", input).body;
  expect(vtt.startsWith("WEBVTT\n\n1\n00:00:00.000 --> 00:00:01.500\n")).toBe(true);
});

test("txt is one [HH:MM:SS] line per paragraph", () => {
  expect(renderExport("txt", input).body).toBe("[00:00:00] 你好\n[01:02:03] later\n");
});

test("md puts linked notes before the full transcript", () => {
  const md = renderExport("md", input).body;
  expect(md).toContain("要点 [01:05](https://www.bilibili.com/video/BV1xx?t=65)");
  expect(md).toContain("已链接 [00:02](https://x.test)");
  expect(md.indexOf("## 概要")).toBeLessThan(md.indexOf("## 完整转录"));
  expect(md).toContain("- [00:00:00](https://www.bilibili.com/video/BV1xx?t=0) 你好");
  expect(renderExport("md", { ...input, platform: "upload", sourceUrl: null }).body).toContain(
    "- [00:00:00] 你好",
  );
});

test("stamps stay plain where there is nothing to link to", () => {
  expect(linkTimestamps("看 [1:02:03]", "upload", null)).toBe("看 [1:02:03]");
  expect(linkTimestamps("## 小节 [00:09 ~ 00:34]", "upload", null)).toBe("## 小节 [00:09 ~ 00:34]");
});

test("a range links to where it starts, whichever separator it is written with", () => {
  const bv = "https://www.bilibili.com/video/BV1xx";
  expect(
    linkTimestamps(
      "## 低年级 [00:09 ~ 00:34]\n## 三年级 [00:34-1:35]\n## 长大以后 [1:02:50 至 1:03:35]",
      "bilibili",
      bv,
    ),
  ).toBe(
    `## 低年级 [00:09 ~ 00:34](${bv}?t=9)\n` +
      `## 三年级 [00:34-1:35](${bv}?t=34)\n` +
      `## 长大以后 [1:02:50 至 1:03:35](${bv}?t=3770)`,
  );
  const linked = "## 低年级 [00:09 ~ 00:34](https://x.test)";
  expect(linkTimestamps(linked, "bilibili", bv)).toBe(linked);
});

test("md moves notes that have their own title one level under the video title", () => {
  const notes = [
    "# 笔记标题",
    "导语。",
    "",
    "## 小节 [00:09 ~ 00:34]",
    "- 要点",
    "",
    "```",
    "# 代码里的注释",
    "```",
    "",
    "#话题 不是标题",
    "## 总结",
    "###### 第六级",
  ].join("\n");
  const md = renderExport("md", { ...input, notesMarkdown: notes }).body;
  expect(md.slice(0, md.indexOf("## 完整转录"))).toBe(
    [
      "# 标题",
      "",
      "## 笔记标题",
      "导语。",
      "",
      "### 小节 [00:09 ~ 00:34](https://www.bilibili.com/video/BV1xx?t=9)",
      "- 要点",
      "",
      "```",
      "# 代码里的注释",
      "```",
      "",
      "#话题 不是标题",
      "### 总结",
      "###### 第六级",
      "",
      "",
    ].join("\n"),
  );
  // Notes without a title of their own keep their headings exactly as written.
  expect(renderExport("md", input).body).toStartWith("# 标题\n\n## 概要\n\n要点");
});

test("speakers are named in text exports, and in subtitles where they change", () => {
  const talk = [
    { index: 0, startMs: 0, endMs: 1_000, text: "成绩好吗？", speaker: 0 },
    { index: 1, startMs: 1_000, endMs: 2_000, text: "有过波动，", speaker: 1 },
    { index: 2, startMs: 2_000, endMs: 3_000, text: "后来好了。", speaker: 1 },
  ];
  const withSpeakers = { ...input, segments: talk };
  expect(renderExport("txt", withSpeakers).body).toBe(
    "[00:00:00] 说话人 1：成绩好吗？\n[00:00:01] 说话人 2：有过波动，后来好了。\n",
  );
  expect(renderExport("md", withSpeakers).body).toContain(
    "- [00:00:01](https://www.bilibili.com/video/BV1xx?t=1) 说话人 2：有过波动，后来好了。",
  );
  expect(
    renderExport("srt", withSpeakers)
      .body.split("\n\n")
      .map((cue) => cue.split("\n")[2]),
  ).toEqual(["说话人 1：成绩好吗？", "说话人 2：有过波动，", "后来好了。"]);
});
