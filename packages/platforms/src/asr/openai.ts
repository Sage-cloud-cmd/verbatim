import type { SegmentInput } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { invalidResponse } from "../failures";
import { type CallPolicy, callProvider, type Fetch, isRecord, parseJson } from "../net/http";
import { splitTimedText } from "./sentences";

/**
 * Longest chunk for OpenAI-style recognizers. They return text without timestamps, and each
 * sentence's time is estimated inside its chunk, so shorter chunks mean more accurate times.
 */
export const OPENAI_MAX_CHUNK_MS = 20_000;
/**
 * Longest chunk for a recognizer that times its own sentences (`timesSentences`): the times no
 * longer depend on the chunk, so fewer, longer requests go out (Groq's free tier allows 20 a
 * minute). 120 s of 16 kHz mono WAV is about 3.8 MB, well under both vendors' 25 MB.
 */
export const TIMED_WHISPER_MAX_CHUNK_MS = 120_000;
/**
 * Chunks recognised side by side at most: each takes about a second, so four at a time already
 * send some 200 requests a minute, and these providers publish no limit to stay under.
 */
export const OPENAI_MAX_LANES = 4;

export type OpenAiAsrContext = { fetch: Fetch; userAgent: string };

/**
 * The vendors and models documented (2026-10) to answer `response_format=verbose_json` with
 * `timestamp_granularities[]=segment`: OpenAI's whisper-1 (its gpt-4o transcribers take `json`
 * only) and Groq's whisper-large-v3 and -turbo. Exactly these: anyone else may answer extra
 * fields with a 400, so they are sent nothing but `model` and `file`.
 */
const TIMED_WHISPER: Readonly<Record<string, readonly string[]>> = {
  "https://api.openai.com/v1": ["whisper-1"],
  "https://api.groq.com/openai/v1": ["whisper-large-v3", "whisper-large-v3-turbo"],
};

/** Whether this base and model time their own sentences (see `TIMED_WHISPER`). */
export function timesSentences(base: string, model: string): boolean {
  return Object.hasOwn(TIMED_WHISPER, base) && (TIMED_WHISPER[base]?.includes(model) ?? false);
}

/** A sentence as the recognizer timed it, in seconds from the start of the chunk. */
export type TimedSegment = { start: number; end: number; text: string };

/** What one request heard: the text, and its sentences when the recognizer timed them. */
export type HeardWav = { text: string; segments: TimedSegment[] | null };

/** `verbose_json` segments, or null when any of them is not what the API documents. */
function segmentsOf(payload: Record<string, unknown>): TimedSegment[] | null {
  const { segments } = payload;
  if (!Array.isArray(segments)) return null;
  const found: TimedSegment[] = [];
  for (const segment of segments) {
    if (!isRecord(segment)) return null;
    const { start, end, text } = segment;
    if (typeof start !== "number" || typeof end !== "number" || typeof text !== "string") {
      return null;
    }
    if (start < 0 || end < start) return null;
    found.push({ start, end, text });
  }
  return found;
}

/**
 * `POST {base}/audio/transcriptions` with `model` and a WAV `file`; for a recognizer that times
 * its sentences (`timesSentences`) also `verbose_json` with segment timestamps. Returns the text,
 * and those sentences when they came back well-formed.
 */
export async function transcribeWav(
  ctx: OpenAiAsrContext,
  base: string,
  credentials: Credentials,
  wav: Uint8Array,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<HeardWav> {
  const timed = timesSentences(base, credentials.model);
  const form = new FormData();
  form.append("model", credentials.model);
  form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav");
  if (timed) {
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
  }
  const payload = parseJson(
    await callProvider({
      fetch: ctx.fetch,
      url: `${base}/audio/transcriptions`,
      init: {
        method: "POST",
        body: form,
        headers: { Authorization: `Bearer ${credentials.apiKey}`, "User-Agent": ctx.userAgent },
      },
      policy,
      signal,
      secret: credentials.apiKey,
    }),
  );
  if (!isRecord(payload) || typeof payload.text !== "string") throw invalidResponse();
  return { text: payload.text, segments: timed ? segmentsOf(payload) : null };
}

/**
 * One chunk's sentences in absolute time. Sentences the recognizer timed are moved by the chunk's
 * start and kept inside it, never starting before the one ahead ends; empty ones are dropped.
 * Without them (or when none holds text while the text has some), the text is shared out over the
 * chunk as for any recognizer that does not time its sentences.
 */
export function chunkSentences(
  heard: HeardWav,
  chunk: { startMs: number; endMs: number },
): SegmentInput[] {
  const estimate = () => splitTimedText(heard.text, chunk.startMs, chunk.endMs);
  if (heard.segments === null) return estimate();
  const at = (seconds: number) =>
    Math.min(chunk.endMs, Math.max(chunk.startMs, chunk.startMs + Math.round(seconds * 1000)));
  const sentences: SegmentInput[] = [];
  let previous = chunk.startMs;
  for (const segment of heard.segments) {
    const text = segment.text.trim();
    if (text === "") continue;
    const startMs = Math.max(at(segment.start), previous);
    const endMs = Math.max(at(segment.end), startMs);
    sentences.push({ startMs, endMs, text });
    previous = endMs;
  }
  if (sentences.length === 0 && heard.text.trim() !== "") return estimate();
  return sentences;
}
