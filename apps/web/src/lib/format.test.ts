import { describe, expect, test } from "bun:test";
import type { TranscriptState } from "@verbatim/contract";
import {
  cardFailure,
  exportFilename,
  notesWritingLabel,
  ringShare,
  shortTitle,
  splitHashtags,
  submittedText,
  thinkingTitle,
  tidyDraftTail,
  titleSize,
  transcriptLabel,
  truncate,
} from "./format";

test("a card's ring never shrinks on the way from queued to done", () => {
  const steps = [
    { state: "queued", position: 1 },
    { state: "fetching" },
    { state: "transcribing", progress: 0 },
    { state: "transcribing", progress: 12 },
    { state: "transcribing", progress: 40 },
    { state: "transcribing", progress: 100 },
    { state: "ready" },
  ] as const;
  const shares = steps.map(ringShare);
  expect(shares).toEqual(shares.toSorted((a, b) => a - b));
  // Empty while waiting, the real figure once it is past the fetching arc, full at the end.
  expect(shares[0]).toBe(0);
  expect(shares[4]).toBe(40);
  expect(shares.at(-1)).toBe(100);
});

test("while the worker is not running, a place in the queue is not shown as a wait that will end", () => {
  const queued = { state: "queued", position: 2 } as const;
  expect(transcriptLabel(queued)).toBe("排队中 · 第 2 位");
  expect(transcriptLabel(queued, true)).toBe("转录服务暂时没在运行");
  // Only the queue is renamed: what is known to be so stays as it is.
  expect(transcriptLabel({ state: "ready" }, true)).toBe("已转录");
  expect(transcriptLabel({ state: "transcribing", progress: 40 }, true)).toBe("转录中 40%");
});

test("fetching says how much of the audio has arrived when that is known, and only then", () => {
  expect(transcriptLabel({ state: "fetching", progress: 45 })).toBe("正在获取音频 45%");
  expect(transcriptLabel({ state: "fetching", progress: 0 })).toBe("正在获取音频 0%");
  expect(transcriptLabel({ state: "fetching", progress: null })).toBe("正在获取音频");
  expect(transcriptLabel({ state: "fetching" })).toBe("正在获取音频");
  // A transcript there is to read, though transcribing it again failed: still 已转录.
  const failedAgain = {
    state: "ready",
    retryFailed: { code: "asr_failed", detail: null },
  } as const;
  expect(transcriptLabel(failedAgain)).toBe("已转录");
});

test("a link or file taken is announced as the answer has it, promising nothing more", () => {
  const taken = (transcript: TranscriptState, reused = false) =>
    submittedText({ video: { transcript }, reused });
  expect(taken({ state: "queued", position: 4 })).toBe("已提交，排第 4 位");
  // No place yet (not ready to be picked up): no time is promised either.
  expect(taken({ state: "queued", position: null })).toBe("已提交，等待转录");
  // An extension import: its audio is on its way first.
  expect(taken({ state: "fetching" })).toBe("已提交，正在获取音频");
  expect(taken({ state: "transcribing", progress: 0 })).toBe("已提交，正在转录");
  for (const said of [taken({ state: "queued", position: 1 }), taken({ state: "fetching" })]) {
    expect(said).not.toContain("马上");
  }
  // Already in the library: what became of it.
  expect(taken({ state: "ready" }, true)).toBe("这个视频已经在库里了");
});

test("a link already in the library is said to be queued again only if it had failed", () => {
  const queued = { state: "queued", position: 2 } as const;
  const answer = { video: { transcript: queued }, reused: true };
  const held = (transcript: TranscriptState) => ({ transcript });
  expect(
    submittedText(answer, held({ state: "failed", error: { code: "asr_failed", detail: null } })),
  ).toBe("这个视频已在库里，上次转录失败，已重新排队");
  // Queued anyway: sent again while the server restarted after the first try had gone through,
  // or still waiting from before. Nothing failed.
  expect(submittedText(answer)).toBe("已提交，排第 2 位");
  expect(submittedText(answer, held(queued))).toBe("已提交，排第 2 位");
  const running: TranscriptState = { state: "transcribing", progress: 5 };
  expect(submittedText({ video: { transcript: running }, reused: true })).toBe("已提交，正在转录");
});

const BILIBILI =
  "北大学霸：小时候不理解妈妈，给我安排各种学习，长大了才发现，妈妈让我学的东西最终都反哺到我成长当中#家庭教育 #育儿经验分享 #智慧父母 #家长必看 #教育规划";

test("truncate counts characters, not UTF-16 units, and marks the cut", () => {
  expect(truncate("短标题", 24)).toBe("短标题");
  expect(truncate("一二三四五六", 4)).toBe("一二三四…");
  expect(truncate("👍👍👍", 2)).toBe("👍👍…");
});

test("shortTitle drops the tags before shortening", () => {
  expect(shortTitle(BILIBILI)).toBe("北大学霸：小时候不理解妈妈，给我安排各种学习，长…");
  expect(shortTitle("三分钟讲清楚复利 #理财")).toBe("三分钟讲清楚复利");
});

test("export file names are tag-free, bounded and safe on every OS", () => {
  expect(exportFilename(BILIBILI, "md")).toBe(
    "北大学霸：小时候不理解妈妈，给我安排各种学习，长大了才发现，妈妈让我学的东西最终都反哺到我成长当中.md",
  );
  const name = exportFilename(`a/b\\c:d*e?"f"<g>|h\ni ${"长".repeat(100)}`, "srt");
  expect(name).toBe(`a_b_c_d_e_f_g_h i ${"长".repeat(42)}.srt`);
  expect(exportFilename("...", "txt")).toBe("verbatim.txt");
});

test("long titles step down in size; Latin letters count about half", () => {
  expect(titleSize("【线性代数】特征值与特征向量的几何意义")).toBe("l");
  expect(titleSize("How transformers read text")).toBe("l");
  expect(titleSize(splitHashtags(BILIBILI).text)).toBe("s");
  expect(titleSize("x".repeat(150))).toBe("xs");
  expect(titleSize("长".repeat(30))).toBe("m");
});

test("the notes progress line follows the writer's progress bands, the thinking and the draft", () => {
  expect(notesWritingLabel(0, null, null)).toBe("模型正在阅读和思考…");
  // Long transcripts: chunks are read up to 60 % before anything is written.
  expect(notesWritingLabel(30, null, null)).toBe("正在读转录 30%");
  expect(notesWritingLabel(60, null, null)).toBe("模型正在阅读和思考…");
  expect(notesWritingLabel(2, null, "先通读转录")).toBe("正在深度思考 · 已想约 5 字");
  expect(notesWritingLabel(60, null, "想".repeat(345))).toBe("正在深度思考 · 已想约 350 字");
  // Once notes are being written, the draft is what counts.
  expect(notesWritingLabel(8, "## 一句话总结\n- **远程团队**：uses docs [01:02]", "想过了")).toBe(
    "正在写笔记 · 已写约 11 字",
  );
  expect(notesWritingLabel(70, "字".repeat(1234), null)).toBe("正在写笔记 · 已写约 1230 字");
  expect(notesWritingLabel(90, "字".repeat(1234), "想过了")).toBe("正在整理");
});

test("the thinking panel says how much was thought, during and after", () => {
  expect(thinkingTitle("Let me read the transcript first。先读", false)).toBe("思考过程");
  expect(thinkingTitle("想".repeat(1234), true)).toBe("已深度思考（约 1230 字）");
});

test("a draft cut off mid-stream renders without half-written marks", () => {
  const done = "## 概览\n- **特征向量**：方向不变 [00:14]";
  expect(tidyDraftTail(done)).toBe(done);
  for (const half of ["[", "[0", "[00:", "[00:1"]) {
    expect(tidyDraftTail(`- 方向不变 ${half}`)).toBe("- 方向不变 ");
  }
  // A section heading's range, still arriving; a whole one stays.
  for (const half of [
    "[00:09 ",
    "[00:09 ~",
    "[00:09 ~ 0",
    "[00:09 ~ 00:3",
    "[00:09 ~ 00:34",
    "[00:09-00:3",
  ]) {
    expect(tidyDraftTail(`## 低年级 ${half}`)).toBe("## 低年级 ");
  }
  expect(tidyDraftTail("## 低年级 [00:09 ~ 00:34]")).toBe("## 低年级 [00:09 ~ 00:34]");
  expect(tidyDraftTail("## 概览\n- **特征向")).toBe("## 概览\n- 特征向");
  expect(tidyDraftTail("- **特征向量*")).toBe("- 特征向量");
  expect(tidyDraftTail("- **特征向量**：解特征方程 `det(A")).toBe(
    "- **特征向量**：解特征方程 det(A",
  );
  // Only the last line: a link-like bracket that is not a time, and earlier lines, stay as they are.
  expect(tidyDraftTail("- 见 [官方文档")).toBe("- 见 [官方文档");
  expect(tidyDraftTail("- 乘号写作 **\n- 二")).toBe("- 乘号写作 **\n- 二");
  expect(tidyDraftTail("```ts")).toBe("```ts");
});

describe("cardFailure", () => {
  const general = "转录失败：语音识别的余额或免费额度不够了";
  test("an account refusal shows the primary's own reason, without its HTTP code", () => {
    const error = {
      code: "asr_quota_exceeded" as const,
      detail:
        "百炼账户欠费：到百炼控制台的费用中心补交后，再重新转录（HTTP 400 Arrearage）；硅基流动余额不足：充值后再重新转录（HTTP 402）",
    };
    expect(cardFailure("转录失败", error, general)).toBe(
      "转录失败：百炼账户欠费：到百炼控制台的费用中心补交后，再重新转录",
    );
  });
  test("other failures, and refusals without a reason, keep the general line", () => {
    expect(
      cardFailure("转录失败", { code: "asr_failed", detail: "百炼返回 HTTP 503" }, general),
    ).toBe(general);
    expect(cardFailure("转录失败", { code: "asr_quota_exceeded", detail: null }, general)).toBe(
      general,
    );
  });
});
