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

const ask = (fetch: typeof globalThis.fetch, provider: Credentials["provider"] = "dashscope") =>
  notesChat({ fetch, userAgent: "test" }, "https://llm.example.com/v1", credentials(provider));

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

test("no thinking switch or anything else is added to the request, for any provider", async () => {
  for (const provider of ["dashscope", "siliconflow", "openai_compatible"] as const) {
    const { fetch, bodies } = scripted(() => answer("笔记"));
    expect(await ask(fetch, provider)(messages, signal())).toBe("笔记");
    expect({ provider, keys: Object.keys(bodies[0] ?? {}).sort() }).toEqual({
      provider,
      keys: ["messages", "model", "stream", "temperature"],
    });
  }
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
