import type { Credentials } from "@verbatim/core";
import { invalidResponse } from "../failures";
import { type CallPolicy, callProvider, type Fetch, isRecord, parseJson } from "../net/http";

/**
 * Longest chunk for OpenAI-style recognizers. They return text without timestamps, and each
 * sentence's time is estimated inside its chunk, so shorter chunks mean more accurate times.
 */
export const OPENAI_MAX_CHUNK_MS = 20_000;
/**
 * Chunks recognised side by side at most: each takes about a second, so four at a time already
 * send some 200 requests a minute, and these providers publish no limit to stay under.
 */
export const OPENAI_MAX_LANES = 4;

export type OpenAiAsrContext = { fetch: Fetch; userAgent: string };

/** `POST {base}/audio/transcriptions` with only `model` and a WAV `file`. Returns the text. */
export async function transcribeWav(
  ctx: OpenAiAsrContext,
  base: string,
  credentials: Credentials,
  wav: Uint8Array,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<string> {
  const form = new FormData();
  form.append("model", credentials.model);
  form.append("file", new Blob([wav], { type: "audio/wav" }), "audio.wav");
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
  return payload.text;
}
