import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Credentials } from "@verbatim/core";
import { filterModels, listModels, testProvider } from "./settings";

describe("filterModels", () => {
  const ids = [
    "whisper-1",
    "gpt-4o-mini",
    "FunAudioLLM/SenseVoiceSmall",
    "text-embedding-3-small",
    "gpt-4o-mini",
    "tts-1",
    "deepseek-chat",
    "paraformer-v2",
    "dall-e-3-image",
    42,
    "bad\nid",
    "x".repeat(101),
  ];

  test("speech slots keep speech models, deduplicated and sorted", () => {
    expect(filterModels("asr_primary", ids)).toEqual({
      ok: true,
      models: ["FunAudioLLM/SenseVoiceSmall", "paraformer-v2", "whisper-1"],
      filtered: true,
    });
  });

  test("the LLM slot drops embedding, rerank, TTS, whisper/asr, image, video and moderation models", () => {
    const llm = [...ids, "bge-reranker", "omni-moderation", "wan-video", "qwen3-asr"];
    expect(filterModels("llm", llm)).toEqual({
      ok: true,
      models: ["FunAudioLLM/SenseVoiceSmall", "deepseek-chat", "gpt-4o-mini", "paraformer-v2"],
      filtered: true,
    });
  });

  test("when nothing fits, every valid id comes back unfiltered", () => {
    expect(filterModels("asr_backup", ["gpt-4o", "claude-3"])).toEqual({
      ok: true,
      models: ["claude-3", "gpt-4o"],
      filtered: false,
    });
  });

  test("a list the provider already narrowed is not second-guessed", () => {
    expect(filterModels("asr_primary", ["TeleAI/TeleSpeech", "a"], true)).toEqual({
      ok: true,
      models: ["TeleAI/TeleSpeech", "a"],
      filtered: true,
    });
  });

  test("at most 1000 models", () => {
    const many = Array.from({ length: 1_500 }, (_, i) => `chat-${String(i).padStart(4, "0")}`);
    expect(filterModels("llm", many).models).toHaveLength(1_000);
  });
});

/** Answers by URL; anything unscripted is a 404. Records every URL the key was sent to. */
function fakeProvider(routes: Record<string, () => Response>) {
  const urls: string[] = [];
  const fetch = (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    return routes[url]?.() ?? Response.json({ error: { code: "not_found" } }, { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  return { ctx: { fetch, userAgent: "test" }, urls };
}

const webPage = () =>
  new Response("<!doctype html><title>gateway</title>", {
    headers: { "Content-Type": "text/html" },
  });
const typed = (baseUrl: string, model = ""): Credentials => ({
  provider: "openai_compatible",
  baseUrl,
  model,
  apiKey: "sk-test-key",
});
const signal = () => new AbortController().signal;

// People paste a gateway's homepage (new-api answers every unknown path with its web app, 200)
// when the API lives under /v1.
describe("a typed address that answers with a web page", () => {
  test("the model list is fetched from /v1 and the page is told to use it", async () => {
    const { ctx, urls } = fakeProvider({
      "https://gw.example.com/models": webPage,
      "https://gw.example.com/v1/models": () =>
        Response.json({ data: [{ id: "gpt-4o-mini" }, { id: "text-embedding-3-small" }] }),
    });
    expect(await listModels(ctx, "llm", typed("https://gw.example.com"), signal())).toStrictEqual({
      ok: true,
      models: ["gpt-4o-mini"],
      filtered: true,
      baseUrl: "https://gw.example.com/v1",
    });
    expect(urls).toEqual(["https://gw.example.com/models", "https://gw.example.com/v1/models"]);
  });

  test("an address that works is used as typed, with one request", async () => {
    const { ctx, urls } = fakeProvider({
      "https://gw.example.com/models": () => Response.json({ data: [{ id: "gpt-4o-mini" }] }),
    });
    expect(await listModels(ctx, "llm", typed("https://gw.example.com"), signal())).toStrictEqual({
      ok: true,
      models: ["gpt-4o-mini"],
      filtered: true,
    });
    expect(urls).toHaveLength(1);
  });

  test("an address already ending in a version is not extended", async () => {
    const { ctx, urls } = fakeProvider({ "https://gw.example.com/v1/models": webPage });
    expect(await listModels(ctx, "llm", typed("https://gw.example.com/v1"), signal())).toEqual({
      ok: false,
      reason: "invalid_response",
    });
    expect(urls).toHaveLength(1);
  });

  test("when /v1 is the real API refusing the key, that refusal is reported", async () => {
    const { ctx } = fakeProvider({
      "https://gw.example.com/models": webPage,
      "https://gw.example.com/v1/models": () =>
        Response.json({ error: { message: "no token", type: "new_api_error" } }, { status: 401 }),
    });
    expect(await listModels(ctx, "llm", typed("https://gw.example.com"), signal())).toEqual({
      ok: false,
      reason: "auth_failed",
      providerMessage: "no token",
    });
  });

  test("when /v1 is no API either, the typed address's own problem is reported", async () => {
    const { ctx } = fakeProvider({ "https://gw.example.com/models": webPage });
    expect(await listModels(ctx, "llm", typed("https://gw.example.com"), signal())).toEqual({
      ok: false,
      reason: "invalid_response",
    });
  });

  test("a speech test is not passed by a web page: only real recognition proves the key", async () => {
    const { ctx, urls } = fakeProvider({
      "https://gw.example.com/v1/models": webPage,
      "https://gw.example.com/v1/audio/transcriptions": webPage,
    });
    const credentials = typed("https://gw.example.com/v1", "whisper-1");
    expect(await testProvider(ctx, "asr_primary", credentials, signal())).toEqual({
      ok: false,
      reason: "invalid_response",
    });
    expect(urls).toEqual(["https://gw.example.com/v1/audio/transcriptions"]);
  });

  test("an LLM test passes at /v1 and tells the page to use it", async () => {
    const { ctx } = fakeProvider({
      "https://gw.example.com/chat/completions": webPage,
      "https://gw.example.com/v1/chat/completions": () =>
        Response.json({ choices: [{ message: { role: "assistant", content: "O" } }] }),
    });
    const credentials = typed("https://gw.example.com", "gpt-4o-mini");
    expect(await testProvider(ctx, "llm", credentials, signal())).toStrictEqual({
      ok: true,
      modelMissing: false,
      heard: "O",
      baseUrl: "https://gw.example.com/v1",
    });
  });
});

/** 百炼 as the test meets it: the upload policy, OSS, then recognition answering `answer`. */
function bailian(answer: () => Response) {
  const asked: { url: string; body: unknown }[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    if (url.startsWith("https://dashscope.aliyuncs.com/api/v1/uploads?")) {
      return Response.json({
        data: {
          policy: "p",
          signature: "s",
          upload_dir: "dashscope-instant/abc",
          upload_host: "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com",
          oss_access_key_id: "id",
          x_oss_object_acl: "private",
          x_oss_forbid_overwrite: "true",
        },
      });
    }
    if (url.startsWith("https://dashscope-file-mgr.")) return new Response("");
    return answer();
  }) as unknown as typeof globalThis.fetch;
  return { ctx: { fetch, userAgent: "test" }, asked };
}
const bailianKey: Credentials = {
  provider: "dashscope",
  baseUrl: null,
  model: "qwen-audio-3.1-asr-flash",
  apiKey: "sk-test-key",
};
const recognised = (words: unknown[], text = "今天天气很好。") =>
  Response.json({ output: { text, sentence: { words } } });

describe("the speech test", () => {
  test("on 百炼 plays real speech as MP3, as transcripts do, and shows what was heard", async () => {
    const { ctx, asked } = bailian(() =>
      recognised([
        { begin_time: 0, end_time: 600, text: "今天", punctuation: "" },
        { begin_time: 600, end_time: 1300, text: "天气很好", punctuation: "。" },
      ]),
    );
    expect(await testProvider(ctx, "asr_primary", bailianKey, signal())).toEqual({
      ok: true,
      modelMissing: false,
      heard: "今天天气很好。",
    });
    const recognition = asked.at(-1)?.body as { parameters: { format: string } };
    expect(recognition.parameters.format).toBe("mp3");
  });

  test("on 百炼 fails when the model no longer times its words, as a transcript would", async () => {
    const { ctx } = bailian(() =>
      Response.json({ output: { text: "今天天气很好。", sentence: { words: [] } } }),
    );
    expect(await testProvider(ctx, "asr_primary", bailianKey, signal())).toEqual({
      ok: false,
      reason: "invalid_response",
    });
  });

  test("on 百炼 fails on an account in arrears, which silence could not show", async () => {
    const { ctx } = bailian(() =>
      Response.json({ code: "Arrearage", message: "Access denied" }, { status: 400 }),
    );
    const result = await testProvider(ctx, "asr_primary", bailianKey, signal());
    expect(result).toMatchObject({ ok: false, reason: "quota_exceeded" });
  });

  test("elsewhere has to come back with text; an empty answer does not pass", async () => {
    const answers = [{ text: "  " }, { text: "今天天气很好" }];
    const { ctx, urls } = fakeProvider({
      "https://gw.example.com/v1/audio/transcriptions": () =>
        Response.json(answers.shift() ?? { text: "" }),
    });
    const credentials = typed("https://gw.example.com/v1", "whisper-1");
    expect(await testProvider(ctx, "asr_primary", credentials, signal())).toMatchObject({
      ok: false,
    });
    expect(await testProvider(ctx, "asr_primary", credentials, signal())).toEqual({
      ok: true,
      modelMissing: false,
      heard: "今天天气很好",
    });
    // No model list is asked for: it would prove nothing about the balance.
    expect(urls.every((url) => url.endsWith("/audio/transcriptions"))).toBe(true);
  });
});

describe("the notes-model test", () => {
  test("asks for a short reply with thinking off, and again without the switch for a model that refuses it", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch = (async (_input: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if ("enable_thinking" in body) {
        return Response.json(
          { error: { code: "invalid_parameter", message: "enable_thinking must be true" } },
          { status: 400 },
        );
      }
      return Response.json({ choices: [{ message: { role: "assistant", content: "好" } }] });
    }) as unknown as typeof globalThis.fetch;
    const credentials: Credentials = { ...bailianKey, model: "qwq-plus" };
    expect(await testProvider({ fetch, userAgent: "test" }, "llm", credentials, signal())).toEqual({
      ok: true,
      modelMissing: false,
      heard: "好",
    });
    expect(bodies.map((body) => body.enable_thinking)).toEqual([false, undefined]);
  });
});

describe("a provider's refusal", () => {
  test("comes back in the provider's own words, without the key", async () => {
    const refusal = {
      error: { code: "insufficient_user_quota", message: "用户额度不足 sk-test-key\n(id: 1)" },
    };
    const { ctx } = fakeProvider({
      "https://gw.example.com/v1/chat/completions": () => Response.json(refusal, { status: 403 }),
    });
    const credentials = typed("https://gw.example.com/v1", "grok-4.6");
    expect(await testProvider(ctx, "llm", credentials, signal())).toStrictEqual({
      ok: false,
      reason: "quota_exceeded",
      providerMessage: "用户额度不足 *** (id: 1)",
    });
  });
});

describe("百炼's speech models", () => {
  /** 百炼's native model list as it answered on 2026-10-18 (the ids, two to a page here). */
  const LISTED = [
    "qwen-audio-3.1-asr-flash",
    "qwen-audio-3.0-asr-flash",
    "qwen-audio-3.0-asr-flash-filetrans",
    "fun-asr-flash-2026-06-15",
    "fun-asr",
    "fun-asr-realtime-2026-02-28",
    "speech-biasing",
    "qwen3-asr-flash-filetrans",
    "qwen3-asr-flash",
    "qwen-audio-3.1-asr-flash-filetrans",
    "qwen-audio-3.1-asr-flash-message",
    "paraformer-v2",
    "paraformer-8k-v2",
  ];

  test("are asked of 百炼 itself, every page, and narrowed to recognizers transcripts can use", async () => {
    const urls: string[] = [];
    const fetch = (async (input: string | URL) => {
      const url = new URL(String(input));
      urls.push(url.pathname + url.search);
      const page = Number(url.searchParams.get("page_no"));
      const size = Number(url.searchParams.get("page_size"));
      const models = LISTED.slice((page - 1) * size, page * size).map((model) => ({ model }));
      return Response.json({ output: { total: LISTED.length, models } });
    }) as unknown as typeof globalThis.fetch;
    const answer = await listModels(
      { fetch, userAgent: "test" },
      "asr_primary",
      bailianKey,
      signal(),
    );
    expect(answer).toEqual({
      ok: true,
      models: [
        "qwen-audio-3.1-asr-flash",
        "qwen3-asr-flash",
        "qwen-audio-3.0-asr-flash",
        "fun-asr-flash-2026-06-15",
      ],
      filtered: true,
    });
    expect(urls[0]).toBe("/api/v1/models?capabilities=ASR&page_size=50&page_no=1");
  });

  test("a model that is not the suggested one is not called missing once 测试 hears it with timed words", async () => {
    const { ctx } = bailian(() =>
      recognised([{ begin_time: 0, end_time: 600, text: "今天", punctuation: "。" }]),
    );
    const newer = { ...bailianKey, model: "qwen-audio-3.2-asr-flash" };
    expect(await testProvider(ctx, "asr_primary", newer, signal())).toEqual({
      ok: true,
      modelMissing: false,
      heard: "今天。",
    });
  });
});

describe("the speech-only vendors with APIs of their own", () => {
  const volc: Credentials = {
    provider: "volcengine_speech",
    baseUrl: null,
    model: "bigmodel-flash",
    apiKey: "volc-test-key-0123456789",
  };
  const eleven: Credentials = {
    provider: "elevenlabs",
    baseUrl: null,
    model: "scribe_v2",
    apiKey: "el-test-key-0123456789",
  };
  const clip = readFileSync(join(import.meta.dir, "probe-speech.mp3"));

  /** Answers every request with `answer()`; keeps each one. */
  function vendor(answer: () => Response) {
    const asked: { url: string; headers: Headers; body: unknown }[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      asked.push({ url: String(input), headers: new Headers(init?.headers), body: init?.body });
      return answer();
    }) as unknown as typeof globalThis.fetch;
    return { ctx: { fetch, userAgent: "test" }, asked };
  }
  /** UTF-8 text as `fetch` hands a header over: one character per byte. */
  const latin1 = (text: string) => Buffer.from(text).toString("latin1");
  const volcAnswer = (code: string, status = 200, message = "", body: unknown = {}) =>
    Response.json(body, {
      status,
      headers: { "X-Api-Status-Code": code, "X-Api-Message": message },
    });

  test("offer their one speech model without asking anyone, and nothing for notes", async () => {
    const { ctx, asked } = vendor(() => new Response("unexpected", { status: 500 }));
    expect(await listModels(ctx, "asr_primary", volc, signal())).toEqual({
      ok: true,
      models: ["bigmodel-flash"],
      filtered: false,
    });
    expect(await listModels(ctx, "asr_backup", eleven, signal())).toEqual({
      ok: true,
      models: ["scribe_v2"],
      filtered: false,
    });
    expect(await listModels(ctx, "llm", volc, signal())).toMatchObject({ ok: false });
    expect(await testProvider(ctx, "llm", eleven, signal())).toMatchObject({ ok: false });
    // Not even with an address beside it: its key goes to its own API only.
    const elsewhere = { ...volc, baseUrl: "https://gw.example.com/v1" };
    expect(await testProvider(ctx, "llm", elsewhere, signal())).toMatchObject({ ok: false });
    expect(await listModels(ctx, "llm", elsewhere, signal())).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
  });

  test("火山引擎's test plays the clip as MP3 through its recognition and shows what was heard", async () => {
    const { ctx, asked } = vendor(() =>
      volcAnswer("20000000", 200, "OK", {
        result: {
          utterances: [
            {
              start_time: 0,
              end_time: 3_600,
              text: "今天天气很好。",
              words: [
                { text: "今天", start_time: 0, end_time: 900 },
                { text: "天气很好", start_time: 900, end_time: 3_600 },
              ],
            },
          ],
        },
      }),
    );
    expect(await testProvider(ctx, "asr_primary", volc, signal())).toEqual({
      ok: true,
      modelMissing: false,
      heard: "今天天气很好。",
    });
    expect(asked.map((a) => a.url)).toEqual([
      "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash",
    ]);
    const sent = JSON.parse(String(asked[0]?.body)) as { audio: { data: string } };
    expect(Buffer.from(sent.audio.data, "base64").equals(clip)).toBe(true);
  });

  test("火山引擎's refusals: a wrong key, an empty balance, silence where there is speech", async () => {
    const reason = async (answer: () => Response) =>
      testProvider(vendor(answer).ctx, "asr_primary", volc, signal());
    expect(await reason(() => volcAnswer("45000010", 401, "Invalid X-Api-Key"))).toStrictEqual({
      ok: false,
      reason: "auth_failed",
      providerMessage: "Invalid X-Api-Key",
    });
    expect(await reason(() => volcAnswer("45000030", 403, latin1("账户欠费")))).toMatchObject({
      ok: false,
      reason: "quota_exceeded",
    });
    expect(await reason(() => volcAnswer("20000003"))).toMatchObject({
      ok: false,
      reason: "invalid_response",
    });
  });

  test("ElevenLabs' test plays the clip as MP3 and shows what was heard; its refusals are told apart", async () => {
    const { ctx, asked } = vendor(() =>
      Response.json({
        text: "今天天气很好。",
        words: [{ text: "今天天气很好。", type: "word", start: 0, end: 3.6 }],
      }),
    );
    expect(await testProvider(ctx, "asr_primary", eleven, signal())).toEqual({
      ok: true,
      modelMissing: false,
      heard: "今天天气很好。",
    });
    expect(asked.map((a) => a.url)).toEqual(["https://api.elevenlabs.io/v1/speech-to-text"]);
    const file = (asked[0]?.body as FormData | undefined)?.get("file") as File;
    expect(Buffer.from(await file.bytes()).equals(clip)).toBe(true);
    const refusal = (status: string) => () =>
      Response.json({ detail: { status, message: `nope ${eleven.apiKey}` } }, { status: 401 });
    const wrongKey = await testProvider(
      vendor(refusal("invalid_api_key")).ctx,
      "asr_primary",
      eleven,
      signal(),
    );
    expect(wrongKey).toStrictEqual({
      ok: false,
      reason: "auth_failed",
      providerMessage: "nope ***",
    });
    const spent = await testProvider(
      vendor(refusal("quota_exceeded")).ctx,
      "asr_primary",
      eleven,
      signal(),
    );
    expect(spent).toMatchObject({ ok: false, reason: "quota_exceeded" });
  });
});
