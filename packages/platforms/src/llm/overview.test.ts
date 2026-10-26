import { expect, test } from "bun:test";
import type { Credentials, SeriesOverviewInput } from "@verbatim/core";
import { sleep } from "../net/http";
import { INPUT_MAX_CHARS, writeSeriesOverview } from "./overview";

const credentials: Credentials = {
  provider: "openai_compatible",
  baseUrl: "https://llm.example.com/v1/",
  model: "qwen-test",
  apiKey: "sk-test",
};

/** Answers each request in turn as one streamed event; a number answers with that HTTP status. */
function chat(...answers: (string | number)[]) {
  const prompts: string[] = [];
  const fetch = (async (_input: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    prompts.push(body.messages.at(-1).content);
    const answer = answers[Math.min(prompts.length, answers.length) - 1] ?? "";
    if (typeof answer === "number") return new Response("{}", { status: answer });
    const event = JSON.stringify({ choices: [{ delta: { content: answer } }] });
    return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, prompts };
}

const run = (fetch: typeof globalThis.fetch, input: SeriesOverviewInput) =>
  writeSeriesOverview(
    { fetch, userAgent: "test", pause: (_ms, at) => sleep(0, at) },
    input,
    credentials,
    new AbortController().signal,
  );

const notes = (n: number) =>
  `# 第${n}节的笔记\n这一节的导语${n}。\n\n## 小节甲${n} [00:00 ~ 01:00]\n内容甲${n}\n\n## 小节乙${n} [01:00 ~ 02:00]\n内容乙${n}`;

const input = (indices: number[]): SeriesOverviewInput => ({
  title: "收纳课 #生活",
  platform: "xiaoe",
  parts: indices.map((index) => ({
    index,
    title: `第${index}节 收纳 #生活 #收纳`,
    notes: notes(index),
  })),
});

test("the overview is the summary, then one unordered line per part, named as given, in order", async () => {
  const answer = [
    "从清点讲到维持。",
    "",
    "## 各节要点",
    "5. **模型改过的名字**：讲维持。",
    "1. **第1节 收纳**：讲清点。",
    "2. **第2节 收纳**：讲衣柜。",
  ].join("\n");
  const { fetch, prompts } = chat(answer);
  const parts = input([2, 1, 5]);
  expect(await run(fetch, parts)).toEqual({
    markdown: [
      "从清点讲到维持。",
      "",
      "## 各节要点",
      "- **第1节 收纳**：讲清点。",
      "- **第2节 收纳**：讲衣柜。",
      "- **第5节 收纳**：讲维持。",
    ].join("\n"),
    model: "qwen-test",
  });
  expect(prompts).toHaveLength(1);
  // Names go out without their hashtags, and the times on section headings are left out.
  expect(prompts[0]).toContain("节名：第5节 收纳\n");
  expect(prompts[0]).not.toContain("#生活");
  expect(prompts[0]).not.toContain("[00:00");
});

test("a long series is condensed within the limit, and every part is still in the request", async () => {
  const many: SeriesOverviewInput = {
    title: "长课",
    platform: "bilibili",
    parts: Array.from({ length: 150 }, (_, i) => ({
      index: i + 1,
      title: `第${i + 1}讲`,
      notes: `${notes(i + 1)}\n\n## 小节丙${i + 1}\n${"很长的正文。".repeat(500)}`,
    })),
  };
  const { fetch, prompts } = chat("概述。\n\n## 各节要点\n1. **第1讲**：一句。");
  await run(fetch, many);
  const sent = prompts[0] ?? "";
  // The parts' notes stay within the limit; numbers, names and tags around them are a little more.
  expect(sent.length).toBeLessThan(INPUT_MAX_CHARS + 150 * 60 + 1_000);
  for (let i = 1; i <= 150; i++) {
    expect(sent).toContain(`节号：${i}\n节名：第${i}讲\n笔记：\n# 第${i}节的笔记`);
  }
});

test("parts left out are asked for once, and a part still left out keeps its name alone", async () => {
  const first = "概述。\n\n## 各节要点\n1. **第1节 收纳**：讲清点。";
  const patch = "2. **第2节 收纳**：讲衣柜。";
  const { fetch, prompts } = chat(first, patch);
  const { markdown } = await run(fetch, input([1, 2, 3]));
  expect(markdown).toBe(
    "概述。\n\n## 各节要点\n- **第1节 收纳**：讲清点。\n- **第2节 收纳**：讲衣柜。\n- **第3节 收纳**",
  );
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain("节号：2\n");
  expect(prompts[1]).toContain("节号：3\n");
  expect(prompts[1]).not.toContain("节号：1\n");
});

test("a provider refusal fails like the notes do", async () => {
  await expect(run(chat(401).fetch, input([1]))).rejects.toMatchObject({ code: "llm_auth_failed" });
});
