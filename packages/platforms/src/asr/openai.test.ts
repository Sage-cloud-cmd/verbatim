import { describe, expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import type { CallPolicy } from "../net/http";
import { chunkSentences, transcribeWav } from "./openai";

const KEY = "sk-test-key-for-fakes";
const policy: CallPolicy = {
  attempts: 1,
  delaysMs: [],
  headersMs: 1_000,
  idleMs: 1_000,
  deadline: () => Date.now() + 5_000,
  maxBytes: 1024 * 1024,
};
const typed = (model: string): Credentials => ({
  provider: "openai_compatible",
  baseUrl: null,
  model,
  apiKey: KEY,
});

/** Answers every request with `body`; keeps each request's form. */
function answering(body: unknown) {
  const forms: FormData[] = [];
  const fetch = (async (_input: string | URL, init?: RequestInit) => {
    forms.push(init?.body as FormData);
    return Response.json(body);
  }) as unknown as typeof globalThis.fetch;
  return { ctx: { fetch, userAgent: "test" }, forms };
}

const send = (base: string, model: string, body: unknown = { text: "x" }) => {
  const { ctx, forms } = answering(body);
  const heard = transcribeWav(
    ctx,
    base,
    typed(model),
    new Uint8Array(8),
    policy,
    new AbortController().signal,
  );
  return { heard, forms };
};

const fields = (form: FormData | undefined) => [...(form?.keys() ?? [])];

describe("which recognizers are asked for their sentence times", () => {
  test.each([
    ["https://api.openai.com/v1", "whisper-1"],
    ["https://api.groq.com/openai/v1", "whisper-large-v3"],
    ["https://api.groq.com/openai/v1", "whisper-large-v3-turbo"],
  ])("%s %s: verbose_json with segment timestamps", async (base, model) => {
    const { heard, forms } = send(base, model);
    await heard;
    const form = forms[0];
    expect(form?.get("response_format")).toBe("verbose_json");
    expect(form?.getAll("timestamp_granularities[]")).toEqual(["segment"]);
    expect(form?.get("model")).toBe(model);
  });

  // Anyone else may turn the extra fields down with a 400.
  test.each([
    ["https://api.openai.com/v1", "gpt-4o-transcribe"],
    ["https://api.openai.com/v1", "gpt-4o-mini-transcribe"],
    ["https://api.groq.com/openai/v1", "distil-whisper-large-v3-en"],
    ["https://api.siliconflow.cn/v1", "whisper-1"],
    ["https://gateway.example.com/v1", "whisper-1"],
    ["https://api.openai.com/v1/", "whisper-1"],
  ])("%s %s: only model and file", async (base, model) => {
    const { heard, forms } = send(base, model);
    expect(await heard).toEqual({ text: "x", segments: null });
    expect(fields(forms[0])).toEqual(["model", "file"]);
  });

  test("segments that are not what the API documents are not used", async () => {
    const broken = [
      { text: "a" },
      { text: "a", segments: "no" },
      {
        text: "a",
        segments: [
          { start: 0, end: 1, text: "a" },
          { start: "0", end: 1, text: "b" },
        ],
      },
      { text: "a", segments: [{ start: 2, end: 1, text: "a" }] },
      { text: "a", segments: [{ start: -1, end: 1, text: "a" }] },
      { text: "a", segments: [{ start: 0, end: 1 }] },
      { text: "a", segments: [null] },
    ];
    for (const body of broken) {
      const { heard } = send("https://api.groq.com/openai/v1", "whisper-large-v3", body);
      expect((await heard).segments).toBeNull();
    }
  });
});

describe("a chunk's sentences", () => {
  const chunk = { startMs: 60_000, endMs: 180_000 };

  test("are the recognizer's own, moved by the chunk's start and kept inside it", () => {
    const sentences = chunkSentences(
      {
        text: "Hello there. How are you? Fine.",
        segments: [
          { start: 0.24, end: 2.5, text: " Hello there." },
          { start: 2.5, end: 2.5, text: "  " },
          // Starts before the one ahead ends: moved up to its end.
          { start: 2.4, end: 4.004, text: " How are you?" },
          // Ends past the chunk: clamped to it.
          { start: 119.5, end: 121.2, text: " Fine." },
        ],
      },
      chunk,
    );
    expect(sentences).toEqual([
      { startMs: 60_240, endMs: 62_500, text: "Hello there." },
      { startMs: 62_500, endMs: 64_004, text: "How are you?" },
      { startMs: 179_500, endMs: 180_000, text: "Fine." },
    ]);
  });

  test("without usable times, the text is shared out over the chunk", () => {
    const estimated = [
      { startMs: 60_000, endMs: 120_000, text: "你好。" },
      { startMs: 120_000, endMs: 180_000, text: "再见。" },
    ];
    expect(chunkSentences({ text: "你好。再见。", segments: null }, chunk)).toEqual(estimated);
    // Segments holding no text while the text has some: not to be trusted either.
    const empty = { text: "你好。再见。", segments: [{ start: 0, end: 3, text: " " }] };
    expect(chunkSentences(empty, chunk)).toEqual(estimated);
  });

  test("silence is no sentences", () => {
    expect(chunkSentences({ text: "", segments: [] }, chunk)).toEqual([]);
  });
});
