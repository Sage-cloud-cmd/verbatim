import { expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import { notesChat, type SoFar } from "./chat";

const encoder = new TextEncoder();

/** Server-sent events, one network chunk per event, the way a slow model streams. */
function sse(deltas: Record<string, string>[]): Response {
  const events = [
    ...deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`),
    "data: [DONE]\n\n",
  ];
  const body = new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const answer = (text: string) =>
  sse((text.match(/[\s\S]{1,4}/g) ?? []).map((content) => ({ content })));

/** Records each request body and answers with the next scripted response. */
function scripted(...responses: (() => Response)[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = (async (_input: string | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const next = responses[Math.min(bodies.length, responses.length) - 1];
    return next ? next() : new Response(null, { status: 500 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, bodies };
}

const credentials = (provider: Credentials["provider"]): Credentials => ({
  provider,
  baseUrl: provider === "openai_compatible" ? "https://llm.example.com/v1" : null,
  model: "qwen3.5-plus",
  apiKey: "sk-test",
});

const ask = (
  fetch: typeof globalThis.fetch,
  provider: Credentials["provider"] = "dashscope",
  base = "https://llm.example.com/v1",
) => notesChat({ fetch, userAgent: "test" }, base, credentials(provider));

/** A 400 the way OpenAI-style APIs word it. */
const refused = (message: string) => () =>
  Response.json({ error: { message, code: "InvalidParameter" } }, { status: 400 });

const messages = [{ role: "user" as const, content: "写笔记" }];
const signal = () => new AbortController().signal;

/** Runs one request and keeps every report it made. */
async function reports(response: () => Response, provider?: Credentials["provider"]) {
  const seen: SoFar[] = [];
  const result = await ask(scripted(response).fetch, provider)(messages, signal(), {
    onSoFar: (soFar) => seen.push(soFar),
  });
  return { result, seen };
}

test("百炼 and 硅基流动 are asked not to think, typed in or named; other typed APIs get nothing extra", async () => {
  const cases = [
    ["dashscope", "https://dashscope.aliyuncs.com/compatible-mode/v1", true],
    ["siliconflow", "https://api.siliconflow.cn/v1", true],
    ["openai_compatible", "https://ws-1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", true],
    ["openai_compatible", "https://api.siliconflow.com/v1", true],
    ["openai_compatible", "https://api.openai.com/v1", false],
    ["openai_compatible", "https://notaliyuncs.com/v1", false],
  ] as const;
  for (const [provider, base, switched] of cases) {
    const { fetch, bodies } = scripted(() => answer("笔记"));
    expect(await ask(fetch, provider, base)(messages, signal())).toBe("笔记");
    expect({ base, body: bodies[0] }).toEqual({
      base,
      body: {
        model: "qwen3.5-plus",
        temperature: 0,
        stream: true,
        messages,
        ...(switched ? { enable_thinking: false } : {}),
      },
    });
  }
});

test("a model that refuses the switch is asked again without it, and so is every later request", async () => {
  const { fetch, bodies } = scripted(
    refused("The value of the enable_thinking parameter is restricted to True."),
    () => answer("第一份"),
    () => answer("第二份"),
  );
  const chat = ask(fetch);
  expect(await chat(messages, signal())).toBe("第一份");
  expect(await chat(messages, signal())).toBe("第二份");
  expect(bodies.map((body) => body.enable_thinking)).toEqual([false, undefined, undefined]);
});

test("a 400 about something else is not taken for a refused switch", async () => {
  const { fetch, bodies } = scripted(refused("Range of input length should be [1, 98304]"));
  await expect(ask(fetch)(messages, signal())).rejects.toThrow("HTTP 400");
  expect(bodies).toHaveLength(1);
});

test("each report carries the whole answer so far, growing, ending with the answer", async () => {
  const { result, seen } = await reports(() => answer("## 一句话总结\n远程团队靠书面决策协作。"));
  expect(seen.length).toBeGreaterThan(3);
  const answers = seen.map((soFar) => soFar.answer);
  expect(answers.every((so, i) => i === 0 || so.startsWith(answers[i - 1] ?? "\0"))).toBe(true);
  expect(answers.at(-1)).toBe(result);
  expect(seen.every((soFar) => soFar.thinking === "")).toBe(true);
});

test("reasoning_content is the thinking, never the answer", async () => {
  const { result, seen } = await reports(() =>
    sse([
      { reasoning_content: "先想一想：" },
      { reasoning_content: "用户要笔记。" },
      { content: "## 笔记" },
      { reasoning_content: "再想想" },
      { content: "\n- 要点" },
    ]),
  );
  expect(result).toBe("## 笔记\n- 要点");
  expect(seen).toEqual([
    { thinking: "先想一想：", answer: "" },
    { thinking: "先想一想：用户要笔记。", answer: "" },
    { thinking: "先想一想：用户要笔记。", answer: "## 笔记" },
    { thinking: "先想一想：用户要笔记。再想想", answer: "## 笔记" },
    { thinking: "先想一想：用户要笔记。再想想", answer: "## 笔记\n- 要点" },
  ]);
});

test("an inline <think> block is thinking, open or closed, and never the answer", async () => {
  const notes = "## 笔记\n- 要点";
  const { result, seen } = await reports(
    () => answer(`<think>先列提纲再写</think>\n${notes}`),
    "openai_compatible",
  );
  expect(result).toBe(notes);
  // Thinking shows while the block is still open, half-arrived tags and all left out.
  const open = seen.filter((soFar) => soFar.answer === "");
  expect(open.length).toBeGreaterThan(1);
  expect(open.every((soFar) => "先列提纲再写".startsWith(soFar.thinking))).toBe(true);
  expect(seen.at(-1)).toEqual({ thinking: "先列提纲再写", answer: notes });
  expect(seen.every((soFar) => notes.startsWith(soFar.answer))).toBe(true);
});
