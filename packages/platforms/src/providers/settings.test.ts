import { describe, expect, test } from "bun:test";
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
    expect(urls).toEqual([
      "https://gw.example.com/v1/models",
      "https://gw.example.com/v1/audio/transcriptions",
    ]);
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
      baseUrl: "https://gw.example.com/v1",
    });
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
