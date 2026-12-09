import { describe, expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import { HttpFailure } from "../failures";
import { sleep } from "../net/http";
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
  pause?: (ms: number, signal: AbortSignal) => Promise<void>,
) => notesChat({ fetch, userAgent: "test", pause }, base, credentials(provider));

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

test("百炼 and 硅基流动 are asked not to think, 百炼 also for token counts, typed in or named; other typed APIs get nothing extra", async () => {
  const cases = [
    ["dashscope", "https://dashscope.aliyuncs.com/compatible-mode/v1", true, true],
    ["siliconflow", "https://api.siliconflow.cn/v1", true, false],
    [
      "openai_compatible",
      "https://ws-1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
      true,
      true,
    ],
    ["openai_compatible", "https://api.siliconflow.com/v1", true, false],
    ["openai_compatible", "https://api.openai.com/v1", false, false],
    ["openai_compatible", "https://notaliyuncs.com/v1", false, false],
  ] as const;
  for (const [provider, base, switched, counted] of cases) {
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
        ...(counted ? { stream_options: { include_usage: true } } : {}),
      },
    });
  }
});

/** A stream whose events carry `usage` where the test puts it. */
function sseEvents(events: Record<string, unknown>[]): Response {
  const lines = [
    ...events.map((event) => `data: ${JSON.stringify(event)}\n\n`),
    "data: [DONE]\n\n",
  ];
  const body = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

describe("what each answer said it cost", () => {
  const usageFrom = async (...responses: (() => Response)[]) => {
    const seen: unknown[] = [];
    await ask(scripted(...responses).fetch)(messages, signal(), {
      onUsage: (usage) => seen.push(usage),
    }).catch(() => {});
    return seen;
  };

  test("百炼's last event with no choices, a running count on every event, or one JSON body", async () => {
    expect(
      await usageFrom(() =>
        sseEvents([
          { choices: [{ delta: { content: "笔记" } }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
          {
            choices: [],
            usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 },
          },
        ]),
      ),
    ).toEqual([{ input: 1200, output: 300 }]);
    expect(
      await usageFrom(() =>
        sseEvents([
          {
            choices: [{ delta: { content: "笔" } }],
            usage: { prompt_tokens: 50, completion_tokens: 1 },
          },
          {
            choices: [{ delta: { content: "记" } }],
            usage: { prompt_tokens: 50, completion_tokens: 2 },
          },
        ]),
      ),
    ).toEqual([{ input: 50, output: 2 }]);
    expect(
      await usageFrom(() =>
        Response.json({
          choices: [{ message: { content: "笔记" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 7, completion_tokens: 3 },
        }),
      ),
    ).toEqual([{ input: 7, output: 3 }]);
  });

  test("an answer with no count says null; one cut at the limit and asked again is counted both times", async () => {
    expect(await usageFrom(() => answer("笔记"))).toEqual([null]);
    expect(
      await usageFrom(
        () =>
          sseEvents([
            { choices: [{ delta: { content: "半截" }, finish_reason: "length" }] },
            { choices: [], usage: { prompt_tokens: 100, completion_tokens: 8192 } },
          ]),
        () =>
          sseEvents([
            { choices: [{ delta: { content: "笔记" }, finish_reason: "stop" }] },
            { choices: [], usage: { prompt_tokens: 100, completion_tokens: 9000 } },
          ]),
      ),
    ).toEqual([
      { input: 100, output: 8192 },
      { input: 100, output: 9000 },
    ]);
  });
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

const TEXT =
  "# 远程团队怎么协作\n决定都写成文档。\n\n## 决定写成文档 [00:01 ~ 00:09]\n在评论区讨论。";
const HALF = TEXT.slice(0, 24);

/** One event the way providers send text, with the choice's `finish_reason` when given. */
const say = (content: string, finish: string | null = null) => ({
  choices: [{ delta: { content }, finish_reason: finish }],
});

/** These events and nothing else: no `[DONE]` unless asked for, or a dropped connection. */
function stream(events: unknown[], end: "closed" | "done" | "dropped" = "closed"): Response {
  const lines = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
  if (end === "done") lines.push("data: [DONE]\n\n");
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      const line = lines[sent++];
      if (line !== undefined) controller.enqueue(encoder.encode(line));
      else if (end === "dropped") controller.error(new Error("ECONNRESET"));
      else controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const finished = () => stream([say(TEXT)], "done");

type Outcome = { answer?: string; error?: unknown };
const settled = (asked: Promise<string>): Promise<Outcome> =>
  asked.then(
    (answer) => ({ answer }),
    (error: unknown) => ({ error }),
  );

/** Runs one request against the scripted answers; pauses are recorded, not waited for. */
async function outcome(...responses: (() => Response)[]) {
  const { fetch, bodies } = scripted(...responses);
  const waits: number[] = [];
  const pause = async (ms: number) => void waits.push(ms);
  const result = await settled(ask(fetch, "dashscope", undefined, pause)(messages, signal()));
  return { ...result, requests: bodies.length, waits };
}

describe("an answer the provider did not finish", () => {
  test("whole: a finish reason that is not a cut, the terminator alone, or one JSON body", async () => {
    const whole = {
      "stop, no terminator": () => stream([say(HALF), say(TEXT.slice(HALF.length), "stop")]),
      "a reason this code has never seen": () => stream([say(TEXT, "eos")]),
      "the terminator, no reason": () => stream([say(TEXT)], "done"),
      "the terminator as the last bytes, no line end after it": () =>
        new Response(`data: ${JSON.stringify(say(TEXT))}\n\ndata: [DONE]`, {
          headers: { "content-type": "text/event-stream" },
        }),
      "a JSON body": () =>
        Response.json({ choices: [{ message: { content: TEXT }, finish_reason: "stop" }] }),
      "a JSON body without a reason": () =>
        Response.json({ choices: [{ message: { content: TEXT } }] }),
    };
    for (const [name, response] of Object.entries(whole)) {
      expect({ name, ...(await outcome(response)) }).toEqual({
        name,
        answer: TEXT,
        requests: 1,
        waits: [],
      });
    }
  });

  test("a stream that just ends, or drops, is asked for once more; what had arrived is never the answer", async () => {
    for (const end of ["closed", "dropped"] as const) {
      const cut = () => stream([say(HALF)], end);
      expect(await outcome(cut, () => stream([say(TEXT)], "done"))).toEqual({
        answer: TEXT,
        requests: 2,
        waits: [2_000],
      });
      const twice = await outcome(cut);
      expect(twice.error).toMatchObject({
        code: "llm_failed",
        detail: "百炼的回答没写完，连接就断了",
      });
      expect(twice.requests).toBe(2);
    }
  });

  test("the output limit: asked once more with room to write; cut again, or no room the model takes, is a failure that says so", async () => {
    const cut = {
      stream: () => stream([say(HALF), say("", "length")], "done"),
      json: () =>
        Response.json({ choices: [{ message: { content: HALF }, finish_reason: "length" }] }),
    };
    const limit = {
      code: "llm_failed",
      detail: "百炼的模型达到了输出长度上限，内容没有写完（length）",
    };
    const tooMuch = refused("Range of max_tokens should be [1, 8192]");
    const run = async (...responses: (() => Response)[]) => {
      const { fetch, bodies } = scripted(...responses);
      const result = await settled(ask(fetch)(messages, signal()));
      return { ...result, room: bodies.map((body) => body.max_tokens ?? null) };
    };
    for (const response of Object.values(cut)) {
      // The first request leaves the limit to the provider; only a cut answer asks for room.
      expect(await run(response, finished)).toEqual({ answer: TEXT, room: [null, 16_384] });
      // A model that does not take that much is asked for less.
      expect(await run(response, tooMuch, finished)).toEqual({
        answer: TEXT,
        room: [null, 16_384, 8_192],
      });
      const again = await run(response, response);
      expect(again.error).toMatchObject(limit);
      expect(again.room).toEqual([null, 16_384]);
      // No size it takes: the failure is the cut, not the refusals that followed.
      const none = await run(response, tooMuch, tooMuch);
      expect(none.error).toMatchObject(limit);
      expect(none.room).toEqual([null, 16_384, 8_192]);
    }
    // Nothing asks for room on its own: a refusal that follows no cut is the failure it is.
    const refusedFirst = await run(tooMuch);
    expect(refusedFirst.error).not.toMatchObject(limit);
    expect(refusedFirst.room).toEqual([null]);
  });

  test("a content filter, as a finish reason or an error event: a failure that says so, not sent again", async () => {
    const inspected = {
      error: { code: "data_inspection_failed", message: "Output data may contain 不合适的内容" },
    };
    const filtered = {
      content_filter: () => stream([say(HALF), say("", "content_filter")], "done"),
      data_inspection_failed: () => stream([say(HALF), inspected]),
    };
    for (const [word, response] of Object.entries(filtered)) {
      const { error, requests } = await outcome(response);
      expect(error).toMatchObject({
        code: "llm_failed",
        detail: `百炼的内容审核拦下了这次输出（${word}）`,
      });
      expect(requests).toBe(1);
    }
  });

  test("an error event after some text is the provider's failure with its own code, never the text", async () => {
    const failing = (code: string) => () =>
      stream([say(HALF), { error: { code, message: "provider's own words" } }]);
    // Money: not worth another request.
    const broke = await outcome(failing("insufficient_quota"));
    expect(broke.error).toBeInstanceOf(HttpFailure);
    expect(broke.error).toMatchObject({
      problem: { kind: "stream_error", code: "insufficient_quota" },
      providerMessage: null,
    });
    expect(broke.requests).toBe(1);
    // A provider that gave up half way, by an event or by its finish reason: once more.
    const gaveUp = [failing("server_error"), () => stream([say(HALF, "network_error")], "done")];
    for (const response of gaveUp) {
      expect(await outcome(response, () => stream([say(TEXT)], "done"))).toEqual({
        answer: TEXT,
        requests: 2,
        waits: [2_000],
      });
    }
    const again = await outcome(failing("server_error"));
    expect(again.error).toMatchObject({ problem: { kind: "stream_error", code: "server_error" } });
    expect(again.requests).toBe(2);
  });

  test("thinking that never closes is no answer", async () => {
    const { error } = await outcome(() => stream([say("<think>想了一半")], "done"));
    expect(error).toMatchObject({ problem: { kind: "invalid" } });
  });
});

describe("a request that met trouble that may pass", () => {
  /** A 429 the way OpenAI-style APIs send it, with `Retry-After` when given. */
  const slowDown =
    (retryAfter?: string, code = "rate_limit_exceeded") =>
    () =>
      Response.json(
        { error: { code } },
        { status: 429, headers: retryAfter === undefined ? {} : { "retry-after": retryAfter } },
      );
  const refused = { problem: { kind: "status", status: 429 } };
  /** Long enough for what was just asked to get as far as it can without a pause ending. */
  const moment = () => new Promise((resolve) => setTimeout(resolve, 10));

  test("a rate limit: sent again after 20 s, then 40 s, not a fourth time; one about money, not at all", async () => {
    expect(await outcome(slowDown(), slowDown(), finished)).toEqual({
      answer: TEXT,
      requests: 3,
      waits: [20_000, 40_000],
    });
    expect(await outcome(slowDown())).toMatchObject({
      error: refused,
      requests: 3,
      waits: [20_000, 40_000],
    });
    expect(await outcome(slowDown(undefined, "insufficient_quota"), finished)).toMatchObject({
      error: refused,
      requests: 1,
      waits: [],
    });
  });

  test("Retry-After is waited for as asked, in seconds or as a date; more than a minute is not waited for", async () => {
    const waits = async (retryAfter: string) =>
      (await outcome(slowDown(retryAfter), finished)).waits;
    expect(await waits("7")).toEqual([7_000]);
    expect(await waits("60")).toEqual([60_000]);
    // Not a hot loop when a provider says "now"; the usual pause when it says nothing readable.
    expect(await waits("0")).toEqual([1_000]);
    expect(await waits("soon")).toEqual([20_000]);
    // An HTTP date has no milliseconds: up to a second less than the 30 s asked for.
    const [dated = 0] = await waits(new Date(Date.now() + 30_000).toUTCString());
    expect(dated).toBeGreaterThan(28_000);
    expect(dated).toBeLessThanOrEqual(30_000);
    expect(await outcome(slowDown("61"), finished)).toMatchObject({
      error: refused,
      requests: 1,
      waits: [],
    });
  });

  test("one chat waits two minutes for rate limits in all; the next 429 fails at once", async () => {
    const twice = [slowDown(), slowDown(), finished];
    const { fetch, bodies } = scripted(...twice, ...twice, slowDown());
    const waits: number[] = [];
    const chat = ask(fetch, "dashscope", undefined, async (ms) => void waits.push(ms));
    expect(await chat(messages, signal())).toBe(TEXT);
    expect(await chat(messages, signal())).toBe(TEXT);
    expect(waits).toEqual([20_000, 40_000, 20_000, 40_000]);
    expect(await settled(chat(messages, signal()))).toMatchObject({ error: refused });
    expect(bodies).toHaveLength(7);
    expect(waits).toHaveLength(4);
  });

  test("requests of one chat wait out a rate limit together, and wait once", async () => {
    const waits: number[] = [];
    let release = () => {};
    const pause = (ms: number) => {
      waits.push(ms);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    const { fetch, bodies } = scripted(slowDown(), slowDown(), finished);
    const chat = ask(fetch, "dashscope", undefined, pause);
    // Two are refused together; a third comes while they wait and is held back too.
    const asked = [chat(messages, signal()), chat(messages, signal())];
    await moment();
    asked.push(chat(messages, signal()));
    await moment();
    expect({ sent: bodies.length, waits }).toEqual({ sent: 2, waits: [20_000] });
    release();
    expect(await Promise.all(asked)).toEqual([TEXT, TEXT, TEXT]);
    expect({ sent: bodies.length, waits }).toEqual({ sent: 5, waits: [20_000] });
  });

  test("a job cancelled while it waits for a rate limit stops there", async () => {
    const controller = new AbortController();
    const { fetch, bodies } = scripted(slowDown(), finished);
    // The real pause: over when the time is up, or when the job is cancelled.
    const chat = ask(fetch, "dashscope", undefined, (_ms, at) => sleep(60_000, at));
    const asked = settled(chat(messages, controller.signal));
    await moment();
    controller.abort();
    expect(await asked).toMatchObject({ error: { code: "canceled" } });
    expect(bodies).toHaveLength(1);
  });

  test("5xx: once more after two seconds, not a third time, whatever came before", async () => {
    const down = () => new Response("{}", { status: 503 });
    expect(await outcome(down, finished)).toEqual({ answer: TEXT, requests: 2, waits: [2_000] });
    const still = { error: { problem: { kind: "status", status: 503 } } };
    expect(await outcome(down)).toMatchObject({ ...still, requests: 2, waits: [2_000] });
    expect(await outcome(slowDown(), down, down, finished)).toMatchObject({
      ...still,
      requests: 3,
      waits: [20_000, 2_000],
    });
  });

  test("a request sent again starts over out loud, before the pause", async () => {
    const events: string[] = [];
    const { fetch } = scripted(() => stream([say(HALF)], "dropped"), finished);
    const chat = ask(fetch, "dashscope", undefined, async () => void events.push("(pause)"));
    await chat(messages, signal(), { onSoFar: ({ answer }) => events.push(answer) });
    expect(events).toEqual([HALF.trim(), "", "(pause)", TEXT]);
  });
});
