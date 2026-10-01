import { describe, expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import { notesChat } from "./chat";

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

const refusal = (status: number, message: string, code = "InvalidParameter") =>
  new Response(JSON.stringify({ error: { message, code } }), {
    status,
    headers: { "content-type": "application/json" },
  });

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

const ask = (fetch: typeof globalThis.fetch, provider: Credentials["provider"]) =>
  notesChat({ fetch, userAgent: "test" }, "https://llm.example.com/v1", credentials(provider));

const messages = [{ role: "user" as const, content: "写笔记" }];
const signal = () => new AbortController().signal;

describe("notesChat: thinking", () => {
  test("百炼 and 硅基流动 are asked not to think; a typed OpenAI-compatible API is not", async () => {
    for (const provider of ["dashscope", "siliconflow", "openai_compatible"] as const) {
      const { fetch, bodies } = scripted(() => answer("笔记"));
      expect(await ask(fetch, provider)(messages, signal())).toBe("笔记");
      expect({ provider, switch: bodies[0]?.enable_thinking }).toEqual({
        provider,
        switch: provider === "openai_compatible" ? undefined : false,
      });
    }
  });

  test("a 400 about the switch is sent once more without it, and later requests leave it out", async () => {
    const { fetch, bodies } = scripted(
      () => refusal(400, "The value of the enable_thinking parameter is restricted to True."),
      () => answer("笔记"),
      () => answer("第二份"),
    );
    const chat = ask(fetch, "dashscope");
    expect(await chat(messages, signal())).toBe("笔记");
    expect(await chat(messages, signal())).toBe("第二份");
    expect(bodies.map((body) => "enable_thinking" in body)).toEqual([true, false, false]);
  });

  test("an unknown-parameter 400 counts as refusing the switch", async () => {
    const { fetch, bodies } = scripted(
      () => refusal(400, "Unsupported parameter for this model", "invalid_request_error"),
      () => answer("笔记"),
    );
    expect(await ask(fetch, "siliconflow")(messages, signal())).toBe("笔记");
    expect(bodies).toHaveLength(2);
  });

  test("the switch is dropped only once: a second refusal fails", async () => {
    const { fetch, bodies } = scripted(() => refusal(400, "enable_thinking is not supported"));
    await expect(ask(fetch, "dashscope")(messages, signal())).rejects.toMatchObject({
      problem: { kind: "status", status: 400 },
    });
    expect(bodies).toHaveLength(2);
  });

  test("any other 400 fails at once", async () => {
    for (const [message, code] of [
      ["Model does not exist", "model_not_found"],
      ["Range of input length should be [1, 129024]", "InvalidParameter"],
    ] as const) {
      const { fetch, bodies } = scripted(
        () => refusal(400, message, code),
        () => answer("笔记"),
      );
      await expect(ask(fetch, "dashscope")(messages, signal())).rejects.toMatchObject({
        problem: { kind: "status", status: 400, code },
      });
      expect({ message, requests: bodies.length }).toEqual({ message, requests: 1 });
    }
  });
});

describe("notesChat: the answer as it arrives", () => {
  test("onText gets the whole answer so far, growing, ending with the answer", async () => {
    const { fetch } = scripted(() => answer("## 一句话总结\n远程团队靠书面决策协作。"));
    const seen: string[] = [];
    const result = await ask(fetch, "dashscope")(messages, signal(), {
      onText: (soFar) => seen.push(soFar),
    });
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.every((soFar, i) => i === 0 || soFar.startsWith(seen[i - 1] ?? "\0"))).toBe(true);
    expect(seen.at(-1)).toBe(result);
  });

  test("reasoning_content is neither the answer nor shown", async () => {
    const { fetch } = scripted(() =>
      sse([
        { reasoning_content: "先想一想：" },
        { reasoning_content: "用户要笔记。" },
        { content: "## 笔记" },
        { reasoning_content: "再想想" },
        { content: "\n- 要点" },
      ]),
    );
    const seen: string[] = [];
    const result = await ask(fetch, "dashscope")(messages, signal(), {
      onText: (soFar) => seen.push(soFar),
    });
    expect(result).toBe("## 笔记\n- 要点");
    expect(seen).toEqual(["## 笔记", "## 笔记\n- 要点"]);
  });

  test("an inline <think> block is not shown, not even while it is still open", async () => {
    const { fetch } = scripted(() => answer("<think>先列提纲再写</think>\n## 笔记\n- 要点"));
    const seen: string[] = [];
    const result = await ask(fetch, "openai_compatible")(messages, signal(), {
      onText: (soFar) => seen.push(soFar),
    });
    expect(result).toBe("## 笔记\n- 要点");
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.some((soFar) => /think|提纲/.test(soFar))).toBe(false);
  });
});
