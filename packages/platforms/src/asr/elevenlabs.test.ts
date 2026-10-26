import { describe, expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import { HttpFailure, providerFailure, testFailureReason } from "../failures";
import type { CallPolicy } from "../net/http";
import {
  ELEVENLABS_URL,
  elevenlabsWords,
  probeElevenlabs,
  transcribeElevenlabsChunk,
} from "./elevenlabs";

const KEY = "el-test-key-0123456789abcdef";
const credentials: Credentials = {
  provider: "elevenlabs",
  baseUrl: null,
  model: "scribe_v2",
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

type Seen = { url: string; method: string; headers: Headers; body: FormData };

function elevenlabs(answer: () => Response) {
  const seen: Seen[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body as FormData,
    });
    return answer();
  }) as unknown as typeof globalThis.fetch;
  return { ctx: { fetch, userAgent: "test" }, seen };
}

const word = (text: string, start: number, end: number) => ({ text, type: "word", start, end });
const spacing = (start: number, end: number) => ({ text: " ", type: "spacing", start, end });
const chunk = { startMs: 120_000, endMs: 240_000 };
const run = (ctx: ReturnType<typeof elevenlabs>["ctx"]) =>
  transcribeElevenlabsChunk(
    ctx,
    credentials,
    new Uint8Array([0xff, 0xfb, 1, 2]),
    chunk,
    policy,
    new AbortController().signal,
  );

test("the request: the MP3 chunk with word timestamps, no speakers, no sound events, the key in its header", async () => {
  const { ctx, seen } = elevenlabs(() => Response.json({ text: "", words: [] }));
  await run(ctx);
  const [request] = seen;
  expect(request?.url).toBe(ELEVENLABS_URL);
  expect(request?.method).toBe("POST");
  expect(request?.headers.get("xi-api-key")).toBe(KEY);
  expect(request?.headers.get("Authorization")).toBeNull();
  const form = request?.body;
  expect(form?.get("model_id")).toBe("scribe_v2");
  expect(form?.get("timestamps_granularity")).toBe("word");
  expect(form?.get("diarize")).toBe("false");
  expect(form?.get("tag_audio_events")).toBe("false");
  const file = form?.get("file") as File;
  expect(file.type).toBe("audio/mpeg");
  expect([...(await file.bytes())]).toEqual([0xff, 0xfb, 1, 2]);
});

describe("the answer", () => {
  test("words in absolute time, spacing kept with the word before it, sound events dropped", async () => {
    const { ctx } = elevenlabs(() =>
      Response.json({
        language_code: "eng",
        text: "Hello world. Bye.",
        words: [
          word("Hello", 0.1, 0.5),
          spacing(0.5, 0.6),
          { text: "(laughs)", type: "audio_event", start: 0.6, end: 1.2 },
          word("world.", 1.2, 1.9),
          spacing(1.9, 2.5),
          word("Bye.", 2.5, 2.8),
        ],
      }),
    );
    const { words, refused } = await run(ctx);
    expect(refused).toBeNull();
    expect(words).toEqual([
      { startMs: 120_100, endMs: 120_500, text: "Hello", punctuation: " " },
      { startMs: 121_200, endMs: 121_900, text: "world.", punctuation: " " },
      { startMs: 122_500, endMs: 122_800, text: "Bye.", punctuation: "" },
    ]);
  });

  test("spacing is kept only where the text has it: Chinese words are not pulled apart", () => {
    const chinese = {
      text: "今天天气很好。",
      words: [
        word("今天", 0, 0.8),
        spacing(0.8, 0.8),
        word("天气", 0.8, 1.6),
        spacing(1.6, 1.6),
        word("很好。", 1.6, 3),
      ],
    };
    const heard = elevenlabsWords(chinese, chunk);
    expect(heard.map((w) => w.text + w.punctuation).join("")).toBe("今天天气很好。");
    const english = {
      text: "We  meet again.",
      words: [
        word("We", 0, 0.3),
        // Two spacing items for the two spaces: each takes its own.
        spacing(0.3, 0.35),
        spacing(0.35, 0.4),
        word("meet", 0.4, 0.7),
        spacing(0.7, 0.8),
        word("again.", 0.8, 1.2),
      ],
    };
    const said = elevenlabsWords(english, chunk);
    expect(said.map((w) => w.text + w.punctuation).join("")).toBe("We  meet again.");
    // Words that cannot be found in the text: its spacing is kept as given when the text has any.
    const lost = {
      text: "Hello world",
      words: [word("Hallo", 0, 0.3), spacing(0.3, 0.4), word("world", 0.4, 0.8)],
    };
    expect(
      elevenlabsWords(lost, chunk)
        .map((w) => w.text + w.punctuation)
        .join(""),
    ).toBe("Hallo world");
  });

  test("no words and no text is a chunk nobody speaks in", () => {
    expect(elevenlabsWords({ text: "", words: [] }, chunk)).toEqual([]);
    expect(elevenlabsWords({ text: " ", words: [spacing(0, 1)] }, chunk)).toEqual([]);
  });

  test("text without words, untimed words, or words that go backwards are a broken answer", () => {
    expect(() => elevenlabsWords({ text: "hi", words: [] }, chunk)).toThrow(HttpFailure);
    expect(() => elevenlabsWords({ text: "hi" }, chunk)).toThrow(HttpFailure);
    const untimed = { text: "hi", words: [{ text: "hi", type: "word", start: null, end: 1 }] };
    expect(() => elevenlabsWords(untimed, chunk)).toThrow(HttpFailure);
    const backwards = { text: "a b", words: [word("a", 5, 6), word("b", 1, 2)] };
    expect(() => elevenlabsWords(backwards, chunk)).toThrow(HttpFailure);
  });
});

describe("a refusal", () => {
  const failing = async (response: () => Response) => {
    const { ctx, seen } = elevenlabs(response);
    const error = await run(ctx).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpFailure);
    return { error: error as HttpFailure, requests: seen.length };
  };
  const code = (error: HttpFailure) =>
    (providerFailure("asr", "ElevenLabs", error) as { code: string }).code;
  const refusal = (status: number, detail: string, message: string) => () =>
    Response.json({ detail: { status: detail, message } }, { status });

  test("a wrong key (401) fails the account at once, in its own words without the key", async () => {
    const { error, requests } = await failing(
      refusal(401, "invalid_api_key", `Invalid API key: ${KEY}`),
    );
    expect(code(error)).toBe("asr_auth_failed");
    expect(requests).toBe(1);
    expect(error.providerMessage).toBe("Invalid API key: ***");
    const failure = providerFailure("asr", "ElevenLabs", error) as Error & { detail: string };
    expect(`${failure.message} ${failure.detail}`).not.toContain(KEY);
  });

  test("credits used up (401 quota_exceeded) is the balance, not the key", async () => {
    const { error } = await failing(
      refusal(401, "quota_exceeded", "This request exceeds your quota"),
    );
    expect(code(error)).toBe("asr_quota_exceeded");
    expect(testFailureReason(error)).toBe("quota_exceeded");
  });

  test("the free tier refused from a server (401 detected_unusual_activity) is told as that, not as a wrong key", async () => {
    const { error, requests } = await failing(
      refusal(
        401,
        "detected_unusual_activity",
        "Unusual activity detected. Free Tier usage disabled.",
      ),
    );
    const failure = providerFailure("asr", "ElevenLabs", error) as Error & { detail: string };
    expect(failure.detail).toContain("免费档不能从服务器调用，需要付费档");
    expect(failure.detail).not.toContain("Key 无效");
    expect(requests).toBe(1);
  });

  test("too many requests (429) is tried again", async () => {
    const { requests } = await failing(refusal(429, "too_many_concurrent_requests", "slow down"));
    expect(requests).toBe(3);
  });

  test("a request it will not take (422) is a failure, not tried again", async () => {
    const { error, requests } = await failing(refusal(422, "invalid_parameters", "bad file"));
    expect(code(error)).toBe("asr_failed");
    expect(requests).toBe(1);
  });
});

test("the settings test shows what was heard, and real speech heard as nothing does not pass", async () => {
  const clip = { mp3: new Uint8Array([1, 2, 3]), durationMs: 3_711 };
  const probe = (answer: unknown) =>
    probeElevenlabs(
      elevenlabs(() => Response.json(answer)).ctx,
      credentials,
      clip,
      policy,
      new AbortController().signal,
    );
  const heard = { text: "今天天气很好。", words: [word("今天", 0, 1), word("天气很好。", 1, 3.6)] };
  expect(await probe(heard)).toBe("今天天气很好。");
  await expect(probe({ text: "", words: [] })).rejects.toBeInstanceOf(HttpFailure);
});
