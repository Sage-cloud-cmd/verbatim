import { describe, expect, test } from "bun:test";
import type { SegmentInput } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import {
  cleanSegments,
  notesQualityProblem,
  notesTimestamps,
  renderTranscript,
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

const filler = "这一部分综合讲解了视频的论点、论据和结论，并且给出了具体的例子与适用的条件。";

function notes(stamps: string[], { summary = "## 内容总结", sections = 2 } = {}): string {
  const body = Array.from(
    { length: sections },
    (_, i) => `## 第${i + 1}部分\n\n- ${filler}${stamps[i] ? ` [${stamps[i]}]` : ""}`,
  );
  const extra = stamps.slice(sections).map((s) => `- ${filler} [${s}]`);
  return [summary, `${filler}${filler}${filler}`, ...body, ...extra].join("\n\n");
}

describe("notesQualityProblem", () => {
  const segments = transcript(50, 600); // 50 segments over 10 minutes

  test("good notes pass", () => {
    expect(notesQualityProblem(notes(["00:10", "04:00", "08:30"]), segments)).toBeNull();
  });

  test("too short", () => {
    const short = notes(["00:10", "04:00", "08:30"]).slice(0, 179);
    expect(notesQualityProblem(short, segments)).toBe("内容过短");
  });

  test("needs two ## sections, one of them a summary", () => {
    expect(notesQualityProblem(notes(["00:10", "04:00", "08:30"], { sections: 0 }), segments)).toBe(
      "缺少多级主题结构",
    );
    expect(
      notesQualityProblem(notes(["00:10", "04:00", "08:30"], { summary: "## 开场" }), segments),
    ).toBe("缺少内容总结");
    expect(
      notesQualityProblem(notes(["00:10", "04:00", "08:30"], { summary: "## 概览" }), segments),
    ).toBeNull();
  });

  test("the number of timestamps grows with the transcript", () => {
    expect(notesQualityProblem(notes(["00:10", "08:30"]), segments)).toBe("缺少可追溯时间戳");
    expect(notesQualityProblem(notes(["00:10", "08:30"]), transcript(20, 600))).toBeNull();
    expect(notesQualityProblem(notes(["08:30"]), transcript(20, 600))).toBe("缺少可追溯时间戳");
    expect(notesQualityProblem(notes(["08:30"]), transcript(5, 600))).toBeNull();
  });

  test("videos of 3 minutes or more must be covered to 65 %", () => {
    // 600 s × 0.65 = 390 s = 06:30
    expect(notesQualityProblem(notes(["00:10", "04:00", "06:29"]), segments)).toBe(
      "没有覆盖视频后半段",
    );
    expect(notesQualityProblem(notes(["00:10", "04:00", "06:30"]), segments)).toBeNull();
    expect(notesQualityProblem(notes(["00:05", "00:10", "00:20"]), transcript(50, 170))).toBeNull();
  });

  test("a transcript with bullets in front is not notes", () => {
    const copied = [
      "## 内容总结",
      filler + filler,
      "## 原文",
      ...segments.slice(0, 10).map((s, i) => `- ${s.text} [0${i}:00]`),
      "- 结尾 [09:00]",
    ].join("\n");
    expect(notesQualityProblem(copied, segments)).toBe("逐字复述转录过多，缺少综合提炼");
  });
});

describe("transcript rendering", () => {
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
  const good = notes(["00:10", "04:00", "08:30"]);
  const credentials: Credentials = {
    provider: "openai_compatible",
    baseUrl: "https://llm.example.com/v1/",
    model: "deepseek-chat",
    apiKey: "sk-test",
  };

  /** Streams each answer as server-sent events, a few characters per event. */
  function chat(...answers: string[]) {
    const prompts: string[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://llm.example.com/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      prompts.push(body.messages.at(-1).content);
      const answer = answers[Math.min(prompts.length, answers.length) - 1] ?? "";
      const events = (answer.match(/[\s\S]{1,7}/g) ?? []).map(
        (piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
      );
      return new Response(`${events.join("")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, prompts };
  }

  const run = (fetch: typeof globalThis.fetch) =>
    writeNotes(
      { fetch, userAgent: "test", concurrency: 2 },
      { title: "测试视频", platform: "upload", sourceUrl: null, segments: transcript(50, 600) },
      credentials,
      new AbortController().signal,
      () => {},
    );

  test("notes failing the gate are retried once, naming the problem", async () => {
    const { fetch, prompts } = chat("## 内容总结\n太短", good);
    expect(await run(fetch)).toEqual({ markdown: good, model: "deepseek-chat" });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("上次结果不合格（内容过短）");
  });

  test("notes failing twice are never returned", async () => {
    const { fetch } = chat("## 内容总结\n太短");
    await expect(run(fetch)).rejects.toMatchObject({
      code: "llm_failed",
      detail: "AI 返回的笔记质量未达标：内容过短",
    });
  });
});
