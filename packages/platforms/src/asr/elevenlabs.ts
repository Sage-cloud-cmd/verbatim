import type { Credentials } from "@verbatim/core";
import { invalidResponse } from "../failures";
import { type CallPolicy, callProvider, type Fetch, isRecord, parseJson } from "../net/http";
import type { ChunkWords } from "./dashscope";
import type { Word } from "./sentences";
import { type ChunkWord, placeWords } from "./words";

/** ElevenLabs Speech-to-Text: one synchronous request per chunk, every word timed. */
export const ELEVENLABS_URL = "https://api.elevenlabs.io/v1/speech-to-text";
/** The same two-minute chunks 百炼 gets: shorter chunks side by side finish sooner. */
export const ELEVENLABS_MAX_CHUNK_MS = 120_000;
/** Its plans' concurrency limits are not known here; four at a time, as for OpenAI-style APIs. */
export const ELEVENLABS_MAX_LANES = 4;

export type ElevenlabsContext = { fetch: Fetch; userAgent: string };

/**
 * Words from one chunk's answer, moved to absolute time (`placeWords`). Its `words` are words,
 * the spacing between them and sound events, each typed: spacing goes with the word before it,
 * as much of it as the text has at that point (so Chinese words are not pulled apart), and events
 * are dropped (they are not asked for anyway). No words and no text is a chunk nobody
 * speaks in; text without words is a broken response.
 */
export function elevenlabsWords(
  payload: unknown,
  chunk: { startMs: number; endMs: number },
): Word[] {
  const items = isRecord(payload) ? payload.words : null;
  if (!isRecord(payload) || typeof payload.text !== "string" || !Array.isArray(items)) {
    throw invalidResponse("缺少文本或词列表");
  }
  const full = payload.text;
  const words: ChunkWord[] = [];
  // How far into the text the words so far reach, while each one has been found there in turn.
  let at: number | null = 0;
  for (const item of items) {
    if (!isRecord(item)) throw invalidResponse("词不是对象");
    const { type, text, start, end } = item;
    if (typeof text !== "string") throw invalidResponse("词缺少文字");
    if (type === "spacing") {
      const last = words.at(-1);
      if (!last) continue;
      if (at === null) {
        // Lost track of the text: its spacing is trusted only if the text has any at all.
        if (/\s/.test(full)) last.punctuation += text;
        continue;
      }
      // Only the space the text really has there: none between Chinese words.
      const gap = /^\s+/.exec(full.slice(at))?.[0] ?? "";
      last.punctuation += gap;
      at += gap.length;
      continue;
    }
    if (type !== "word" || text.trim() === "") continue;
    if (typeof start !== "number" || typeof end !== "number") {
      throw invalidResponse("词时间不是数字");
    }
    words.push({ startMs: start * 1000, endMs: end * 1000, text, punctuation: "" });
    if (at !== null) {
      const found = full.indexOf(text, at);
      at = found === -1 ? null : found + text.length;
    }
  }
  if (words.length === 0 && payload.text.trim() !== "") throw invalidResponse("有文本却没有词");
  return placeWords(words, chunk);
}

/** `POST /v1/speech-to-text` with the chunk as MP3, word timestamps on, everything else off. */
async function recognize(
  ctx: ElevenlabsContext,
  credentials: Credentials,
  mp3: Uint8Array,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<unknown> {
  const form = new FormData();
  form.append("model_id", credentials.model);
  form.append("file", new Blob([mp3], { type: "audio/mpeg" }), "audio.mp3");
  form.append("timestamps_granularity", "word");
  form.append("diarize", "false");
  form.append("tag_audio_events", "false");
  return parseJson(
    await callProvider({
      fetch: ctx.fetch,
      url: ELEVENLABS_URL,
      init: {
        method: "POST",
        body: form,
        headers: { "xi-api-key": credentials.apiKey, "User-Agent": ctx.userAgent },
      },
      policy,
      signal,
      secret: credentials.apiKey,
    }),
  );
}

/** One chunk of MP3 through recognition. */
export async function transcribeElevenlabsChunk(
  ctx: ElevenlabsContext,
  credentials: Credentials,
  mp3: Uint8Array,
  chunk: { startMs: number; endMs: number },
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<ChunkWords> {
  const payload = await recognize(ctx, credentials, mp3, policy, signal);
  return { words: elevenlabsWords(payload, chunk), refused: null };
}

/**
 * The settings-page test: the test clip through the same recognition a transcript gets, held to
 * the same rules. Returns what was heard; hearing nothing in real speech fails it.
 */
export async function probeElevenlabs(
  ctx: ElevenlabsContext,
  credentials: Credentials,
  speech: { mp3: Uint8Array; durationMs: number },
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<string> {
  const { words } = await transcribeElevenlabsChunk(
    ctx,
    credentials,
    speech.mp3,
    { startMs: 0, endMs: speech.durationMs },
    policy,
    signal,
  );
  const heard = words
    .map((word) => word.text + word.punctuation)
    .join("")
    .trim();
  if (heard === "") throw invalidResponse("测试语音没有识别出文字");
  return heard.slice(0, 200);
}
