import { describe, expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import { classifyProblem, HttpFailure, providerFailure } from "../failures";
import type { CallPolicy } from "../net/http";
import {
  probeVolcengine,
  transcribeVolcengineChunk,
  VOLCENGINE_URL,
  volcengineProblem,
  volcengineWords,
} from "./volcengine";

const KEY = "volc-test-key-0123456789";
const credentials: Credentials = {
  provider: "volcengine_speech",
  baseUrl: null,
  model: "bigmodel-flash",
  apiKey: KEY,
};
const policy: CallPolicy = {
  attempts: 3,
  delaysMs: [0, 0],
  headersMs: 1_000,
  idleMs: 1_000,
  deadline: () => Date.now() + 5_000,
  maxBytes: 1024 * 1024,
};

type Seen = { url: string; method: string; headers: Headers; body: string };

/** Answers with `answer()` each time; keeps every request. */
function volc(answer: () => Response) {
  const seen: Seen[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: String(init?.body),
    });
    return answer();
  }) as unknown as typeof globalThis.fetch;
  return { ctx: { fetch, userAgent: "test" }, seen };
}

const status = (code: string, httpStatus = 200, message = "", body: unknown = {}) =>
  Response.json(body, {
    status: httpStatus,
    headers: { "X-Api-Status-Code": code, "X-Api-Message": message },
  });

const answer = (utterances: unknown, text = "") =>
  status("20000000", 200, "OK", { audio_info: { duration: 5_000 }, result: { text, utterances } });

const chunk = { startMs: 120_000, endMs: 240_000 };
const run = (ctx: ReturnType<typeof volc>["ctx"], mp3 = new Uint8Array([1, 2, 3, 250])) =>
  transcribeVolcengineChunk(ctx, credentials, mp3, chunk, policy, new AbortController().signal);

describe("the request", () => {
  test("goes to the flash endpoint with the key in its header and the audio inline as base64", async () => {
    const { ctx, seen } = volc(() => answer([]));
    await run(ctx, new Uint8Array([0xff, 0xfb, 0x90, 0x64]));
    const [request] = seen;
    expect(request?.url).toBe(VOLCENGINE_URL);
    expect(request?.method).toBe("POST");
    expect(request?.headers.get("X-Api-Key")).toBe(KEY);
    expect(request?.headers.get("X-Api-Resource-Id")).toBe("volc.bigasr.auc_turbo");
    expect(request?.headers.get("X-Api-Sequence")).toBe("-1");
    expect(request?.headers.get("Content-Type")).toBe("application/json");
    expect(request?.headers.get("X-Api-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(request?.headers.get("Authorization")).toBeNull();
    expect(JSON.parse(request?.body ?? "")).toEqual({
      user: { uid: "verbatim" },
      audio: { data: "//uQZA==", format: "mp3" },
      request: {
        model_name: "bigmodel",
        show_utterances: true,
        enable_punc: true,
        enable_itn: true,
      },
    });
  });

  test("each attempt has a request id of its own", async () => {
    let n = 0;
    const { ctx, seen } = volc(() => (n++ < 2 ? status("55000031", 503) : answer([])));
    await run(ctx);
    const ids = seen.map((s) => s.headers.get("X-Api-Request-Id"));
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });
});

describe("the answer", () => {
  test("words in absolute time, with the utterance's punctuation put back", async () => {
    const { ctx } = volc(() =>
      answer(
        [
          {
            start_time: 100,
            end_time: 1_200,
            text: "你好，世界。",
            words: [
              { text: "你", start_time: 100, end_time: 300 },
              { text: "好", start_time: 300, end_time: 500 },
              { text: "世", start_time: 700, end_time: 900 },
              { text: "界", start_time: 900, end_time: 1_200 },
            ],
          },
        ],
        "你好，世界。",
      ),
    );
    const { words, refused } = await run(ctx);
    expect(refused).toBeNull();
    expect(words).toEqual([
      { startMs: 120_100, endMs: 120_300, text: "你", punctuation: "" },
      { startMs: 120_300, endMs: 120_500, text: "好", punctuation: "，" },
      { startMs: 120_700, endMs: 120_900, text: "世", punctuation: "" },
      { startMs: 120_900, endMs: 121_200, text: "界", punctuation: "。" },
    ]);
  });

  test("English: the untimed spacing items are dropped, the spaces kept, utterances apart", () => {
    const words = volcengineWords(
      {
        result: {
          text: "Hello world. How are you",
          utterances: [
            {
              start_time: 0,
              end_time: 1_000,
              text: "Hello world.",
              words: [
                { text: "Hello", start_time: 0, end_time: 400 },
                { text: " ", start_time: -1, end_time: -1 },
                { text: "world", start_time: 500, end_time: 1_000 },
                // Anything else untimed is left to the text too.
                { text: ".", start_time: -1, end_time: -1 },
              ],
            },
            {
              start_time: 1_500,
              end_time: 2_400,
              text: "How are you",
              words: [
                { text: "How", start_time: 1_500, end_time: 1_700 },
                { text: " ", start_time: -1, end_time: -1 },
                { text: "are", start_time: 1_800, end_time: 2_000 },
                { text: " ", start_time: -1, end_time: -1 },
                { text: "you", start_time: 2_100, end_time: 2_400 },
              ],
            },
          ],
        },
      },
      { startMs: 0, endMs: 120_000 },
    );
    expect(words.map((w) => w.text + w.punctuation).join("")).toBe("Hello world. How are you");
    expect(words.map((w) => w.text)).toEqual(["Hello", "world", "How", "are", "you"]);
    expect(words.every((w) => w.startMs >= 0)).toBe(true);
  });

  test("an utterance whose words do not match its text is kept whole, at its own times", () => {
    const words = volcengineWords(
      {
        result: {
          utterances: [
            {
              start_time: 2_000,
              end_time: 4_000,
              text: "共有20个。",
              words: [
                { text: "共", start_time: 2_000, end_time: 2_200 },
                { text: "有", start_time: 2_200, end_time: 2_400 },
                { text: "二十", start_time: 2_400, end_time: 3_000 },
                { text: "个", start_time: 3_000, end_time: 4_000 },
              ],
            },
          ],
        },
      },
      chunk,
    );
    expect(words).toEqual([
      { startMs: 122_000, endMs: 124_000, text: "共有20个。", punctuation: "" },
    ]);
  });

  test("no speech heard (20000003) is a chunk with no words, not a failure", async () => {
    const { ctx, seen } = volc(() => status("20000003", 200, "silence audio"));
    expect(await run(ctx)).toEqual({ words: [], refused: null });
    expect(seen).toHaveLength(1);
  });

  test("text without utterances, or words that go backwards, is a broken answer", () => {
    expect(() => volcengineWords({ result: { text: "你好" } }, chunk)).toThrow(HttpFailure);
    expect(() => volcengineWords({}, chunk)).toThrow(HttpFailure);
    const backwards = {
      result: {
        utterances: [
          { start_time: 5_000, end_time: 6_000, text: "一", words: [] },
          { start_time: 1_000, end_time: 2_000, text: "二", words: [] },
        ],
      },
    };
    expect(() => volcengineWords(backwards, chunk)).toThrow(HttpFailure);
  });
});

describe("a refusal", () => {
  const failing = async (response: () => Response) => {
    const { ctx, seen } = volc(response);
    const error = await run(ctx).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpFailure);
    return { error: error as HttpFailure, requests: seen.length };
  };
  const code = (error: HttpFailure) =>
    (providerFailure("asr", "火山引擎", error) as { code: string }).code;

  test("a wrong key (HTTP 401, 45000010, as the endpoint answers) fails the account at once", async () => {
    const { error, requests } = await failing(() => status("45000010", 401, "Invalid X-Api-Key"));
    expect(code(error)).toBe("asr_auth_failed");
    expect(requests).toBe(1);
  });

  test("the same code in a 2xx is a wrong key too", async () => {
    const { error } = await failing(() => status("45000010", 200));
    expect(code(error)).toBe("asr_auth_failed");
  });

  test.each(["45000001", "45000002", "45000151"])(
    "a request it will not take (%s) is a failure, not tried again",
    async (volcCode) => {
      const { error, requests } = await failing(() => status(volcCode, 400, "invalid audio"));
      expect(code(error)).toBe("asr_failed");
      expect(requests).toBe(1);
    },
  );

  test("busy (55000031), and its other server codes, are tried again and waited out", async () => {
    for (const [volcCode, http] of [
      ["55000031", 200],
      ["55000031", 503],
      ["55000000", 500],
    ] as const) {
      const { error, requests } = await failing(() => status(volcCode, http, "server busy"));
      expect(requests).toBe(3);
      expect(classifyProblem(error.problem)).toBe("transient");
    }
  });

  test("an answer that speaks of money is an empty balance, whatever its HTTP status", () => {
    for (const message of ["账户欠费", "余额不足", "insufficient balance", "account in arrears"]) {
      for (const http of [200, 400, 403, 429]) {
        expect(classifyProblem(volcengineProblem(http, "45000030", message))).toBe("quota");
      }
      expect(classifyProblem(volcengineProblem(429, null, message))).toBe("quota");
    }
  });

  test("a limit on how much in all (a lifetime or duration type) is used up, not a matter of pace", () => {
    for (const http of [200, 400, 429]) {
      for (const type of ["text_words_lifetime", "audio_duration"]) {
        const problem = volcengineProblem(http, "45000292", `quota exceeded for types: ${type}`);
        expect(classifyProblem(problem)).toBe("quota");
        expect(problem).toMatchObject({ code: "volc.45000292" });
      }
    }
  });

  test("its own trouble says nothing about the balance, whatever the message", () => {
    expect(classifyProblem(volcengineProblem(200, "55000031", "余额服务繁忙"))).toBe("transient");
    expect(classifyProblem(volcengineProblem(503, null, "balance service down"))).toBe("transient");
  });

  // Its limits on pace also say "quota exceeded": waited out with fewer at a time, never billing.
  test.each([
    [429, null, "too many requests"],
    [429, null, "quota exceeded"],
    [429, "45000292", "quota exceeded for types: concurrency"],
    [403, "45000292", "quota exceeded for types: qps"],
    [400, "45000292", "quota exceeded for types: concurrency"],
    [200, "45000292", "quota exceeded for types: qps"],
    // Words that merely end in "no" or "low" before "quota" are not about money.
    [429, null, "piano quota exceeded"],
    [429, null, "allow quota exceeded, slow down"],
  ] as const)("%i %s %s is about pace", (http, volcCode, message) => {
    const problem = volcengineProblem(http, volcCode, message);
    expect(classifyProblem(problem)).toBe("transient");
    expect(problem).toMatchObject({ status: 429 });
  });

  test("a limit on pace is waited out, not failed at once", async () => {
    const { requests } = await failing(() =>
      status("45000292", 403, "quota exceeded for types: concurrency"),
    );
    expect(requests).toBe(3);
  });

  test("an empty balance keeps 火山引擎's own code in what the person reads, never the key", async () => {
    const { error } = await failing(() =>
      status("45000030", 403, Buffer.from(`账户欠费 ${KEY}`).toString("latin1")),
    );
    const failure = providerFailure("asr", "火山引擎", error) as Error & {
      code: string;
      detail: string;
    };
    expect(failure.code).toBe("asr_quota_exceeded");
    expect(failure.detail).toContain("volc.45000030");
    expect(failure.detail).toContain("充值");
    expect(failure.detail).not.toContain(KEY);
  });

  test("a 2xx with a code it does not document is a broken answer", async () => {
    const { error, requests } = await failing(() => status("12345678", 200));
    expect(error.problem.kind).toBe("invalid");
    expect(requests).toBe(1);
  });

  test("never carries the key, even when the provider's message echoes it", async () => {
    const { error } = await failing(() => status("45000010", 401, `bad key ${KEY}`));
    const failure = providerFailure("asr", "火山引擎", error) as Error & { detail: string };
    for (const text of [
      error.message,
      error.providerMessage ?? "",
      failure.detail,
      failure.message,
    ]) {
      expect(text).not.toContain(KEY);
    }
    expect(error.providerMessage).toContain("bad key");
  });
});

describe("the settings test", () => {
  const clip = { mp3: new Uint8Array([1, 2, 3]), durationMs: 3_711 };
  const probe = (ctx: ReturnType<typeof volc>["ctx"]) =>
    probeVolcengine(ctx, credentials, clip, policy, new AbortController().signal);

  test("shows what was heard", async () => {
    const { ctx } = volc(() =>
      answer([
        {
          start_time: 0,
          end_time: 3_600,
          text: "今天天气很好。",
          words: [
            { text: "今天", start_time: 0, end_time: 800 },
            { text: "天气", start_time: 800, end_time: 1_600 },
            { text: "很好", start_time: 1_600, end_time: 3_600 },
          ],
        },
      ]),
    );
    expect(await probe(ctx)).toBe("今天天气很好。");
  });

  test("hearing nothing in real speech does not pass", async () => {
    const { ctx } = volc(() => status("20000003", 200));
    await expect(probe(ctx)).rejects.toBeInstanceOf(HttpFailure);
  });
});

test("a message in Chinese, in the header or else in the body, is read as it was written", async () => {
  const header = await run(
    volc(() => status("45000030", 403, Buffer.from("账户欠费").toString("latin1"))).ctx,
  ).catch((e: HttpFailure) => e);
  expect((header as HttpFailure).providerMessage).toBe("账户欠费");
  expect(classifyProblem((header as HttpFailure).problem)).toBe("quota");
  const body = await run(
    volc(
      () =>
        new Response(JSON.stringify({ header: { message: "余额不足" } }), {
          status: 403,
          headers: { "X-Api-Status-Code": "45000030" },
        }),
    ).ctx,
  ).catch((e: HttpFailure) => e);
  expect((body as HttpFailure).providerMessage).toBe("余额不足");
  expect(classifyProblem((body as HttpFailure).problem)).toBe("quota");
});
