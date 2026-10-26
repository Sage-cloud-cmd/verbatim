import { type Credentials, JobFailure } from "@verbatim/core";
import {
  HttpFailure,
  type HttpProblem,
  invalidResponse,
  isRetryable,
  providerSentence,
} from "../failures";
import { type CallPolicy, Exchange, type Fetch, isRecord, parseJson, withRetry } from "../net/http";
import type { ChunkWords } from "./dashscope";
import type { Word } from "./sentences";
import { type ChunkWord, placeWords } from "./words";

/**
 * 火山引擎豆包语音, 大模型录音文件识别极速版: one synchronous request per chunk, the audio inline
 * as base64, every character timed. The resource (not a model name) says which recognizer runs.
 */
export const VOLCENGINE_URL =
  "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash";
export const VOLCENGINE_RESOURCE = "volc.bigasr.auc_turbo";
/** The same two-minute chunks 百炼 gets: shorter chunks side by side finish sooner. */
export const VOLCENGINE_MAX_CHUNK_MS = 120_000;
/**
 * Chunks recognised side by side at most: a trial account is allowed 3 requests at a time. Paid
 * accounts are allowed more; raise this once that has been measured with a real key.
 */
export const VOLCENGINE_MAX_LANES = 3;

export type VolcengineContext = { fetch: Fetch; userAgent: string };

/** The answer's status, in the `X-Api-Status-Code` header. */
const OK = "20000000";
/** Audio with no speech in it: an answer, with no words. */
const SILENCE = "20000003";
/** `Invalid X-Api-Key`, as the endpoint answers a wrong key (seen 2026-10-26, with HTTP 401). */
const INVALID_KEY = "45000010";
/**
 * Its codes for an empty balance are not documented; its messages are matched instead, for words
 * about money only. "quota" is not one: its limits on pace say "quota exceeded" too.
 */
const MONEY_WORDS =
  /欠费|余额|arrear|\b(?:insufficient|no|low|negative)[\s_-]*(?:account[\s_-]*)?(?:balance|quota|funds?|credits?)\b|\bbalance[\s_-]*(?:is[\s_-]*)?(?:insufficient|not[\s_-]*enough|exhausted)/i;
/**
 * `quota exceeded for types: <type>` (reported for its other speech APIs; not documented for this
 * one): too many requests side by side or per second, so about pace, unless the type is one that
 * runs out for good (`USED_UP_TYPE`).
 */
const LIMITED = "45000292";
/** A limit on how much in all (`…_lifetime`, a duration), not on how fast. */
const USED_UP_TYPE = /types?\s*:\s*[\w.,\s]*?(?:lifetime|duration)/i;

/**
 * Whether the answer says the account's balance or allowance is used up: by its words about money,
 * or by `LIMITED` naming a type that runs out for good. Its own trouble (a 5xx, a 55xxxxxx code)
 * says nothing about the account, whatever its message.
 */
function usedUp(status: number, code: string | null, message: string | null): boolean {
  if (message === null || status >= 500 || code?.startsWith("5")) return false;
  return MONEY_WORDS.test(message) || (code === LIMITED && USED_UP_TYPE.test(message));
}

/**
 * What an answer other than `OK` and `SILENCE` comes to, as any provider's failure: the HTTP
 * status it would have had, and its code as `volc.<digits>`. A wrong key is a 401 (`auth`); codes
 * 45xxxxxx are requests it will not take (a 400, not retried), 55xxxxxx its own trouble (a 503,
 * retried and waited out), but a 4xx keeps its own status. A limit on pace (`LIMITED`, or any
 * 429) is a 429, waited out with fewer requests at a time. An answer that says the balance or
 * allowance is used up (`usedUp`) is an empty balance whatever its HTTP status (a 2xx counts as
 * 402), and keeps its code. A 2xx with a code it does not document is a broken response.
 */
export function volcengineProblem(
  status: number,
  code: string | null,
  message: string | null,
): HttpProblem {
  const named = code !== null && /^\d{1,12}$/.test(code) ? `volc.${code}` : null;
  const answer = (http: number, kept = named): HttpProblem & { kind: "status" } => ({
    kind: "status",
    status: http,
    code: kept,
  });
  const http4xx = status >= 400 && status < 500;
  if (usedUp(status, code, message))
    return { ...answer(status >= 400 ? status : 402), exhausted: true };
  if (code === INVALID_KEY || status === 401) {
    return answer(status === 401 || status === 403 ? status : 401);
  }
  if (code === LIMITED || status === 429) return answer(429);
  if (code?.startsWith("5")) return answer(status >= 500 ? status : 503);
  if (code?.startsWith("4")) return answer(http4xx ? status : 400);
  if (status >= 300) return answer(status);
  return { kind: "invalid", why: "未知的状态码" };
}

/**
 * A header as the server meant it: `fetch` hands header bytes over one character per byte, so
 * UTF-8 text (a message in Chinese) arrives garbled unless it is decoded again.
 */
function utf8Header(raw: string | null): string | null {
  if (raw === null || raw.trim() === "") return null;
  if ([...raw].some((char) => char.charCodeAt(0) > 0xff)) return raw;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(raw, (char) => char.charCodeAt(0)),
    );
  } catch {
    return raw;
  }
}

/** A refusal's message from its body, when the header had none: `{message}` or `{header:{message}}`. */
async function bodyMessage(exchange: Exchange): Promise<unknown> {
  try {
    const payload: unknown = JSON.parse(new TextDecoder().decode(await exchange.bytes(16 * 1024)));
    if (!isRecord(payload)) return null;
    return payload.message ?? (isRecord(payload.header) ? payload.header.message : null);
  } catch (error) {
    if (error instanceof JobFailure) throw error;
    return null;
  }
}

/**
 * One recognition request, its attempts each with a request id of their own. Returns the answer's
 * body, or null for audio it heard no speech in. Redirects are refused, never followed; the key
 * goes in a header to this one host only and is cut out of anything kept from the answer.
 */
async function recognize(
  ctx: VolcengineContext,
  credentials: Credentials,
  mp3: Uint8Array,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<unknown> {
  const body = JSON.stringify({
    user: { uid: "verbatim" },
    audio: { data: Buffer.from(mp3).toString("base64"), format: "mp3" },
    request: { model_name: "bigmodel", show_utterances: true, enable_punc: true, enable_itn: true },
  });
  return withRetry(
    { attempts: policy.attempts, delaysMs: policy.delaysMs, signal, retryable: isRetryable },
    async () => {
      const deadline = policy.deadline();
      if (deadline <= Date.now()) throw new HttpFailure({ kind: "deadline" });
      const exchange = await Exchange.open(
        ctx.fetch,
        VOLCENGINE_URL,
        {
          method: "POST",
          body,
          headers: {
            "X-Api-Key": credentials.apiKey,
            "X-Api-Resource-Id": VOLCENGINE_RESOURCE,
            "X-Api-Request-Id": crypto.randomUUID(),
            "X-Api-Sequence": "-1",
            "Content-Type": "application/json",
            "User-Agent": ctx.userAgent,
          },
        },
        { headersMs: policy.headersMs, idleMs: policy.idleMs, deadline },
        signal,
      );
      try {
        const status = exchange.status;
        if (status >= 300 && status < 400) throw new HttpFailure({ kind: "redirect" });
        const code = exchange.header("X-Api-Status-Code")?.trim() || null;
        const ok = status >= 200 && status < 300;
        if (ok && code === SILENCE) return null;
        if (ok && (code === OK || code === null)) {
          return parseJson(await exchange.bytes(policy.maxBytes));
        }
        const said = utf8Header(exchange.header("X-Api-Message")) ?? (await bodyMessage(exchange));
        const message = providerSentence(said, credentials.apiKey);
        throw new HttpFailure(volcengineProblem(status, code, message), message);
      } finally {
        exchange.close();
      }
    },
  );
}

/**
 * One utterance's words with its punctuation and spacing put back: the words carry neither (an
 * English answer has spacing items of their own, untimed, which are dropped), so the utterance's
 * text is walked and what lies between two words goes with the one before. When a word cannot be
 * found in the text, or none is timed, the utterance is one word of its own, at its own times: the
 * text as it was said matters more than where each character falls.
 */
function utteranceWords(utterance: Record<string, unknown>): ChunkWord[] {
  const { start_time: start, end_time: end, text } = utterance;
  if (typeof start !== "number" || typeof end !== "number" || typeof text !== "string") {
    throw invalidResponse("分句缺少时间或文字");
  }
  const timed: { text: string; startMs: number; endMs: number }[] = [];
  for (const word of Array.isArray(utterance.words) ? utterance.words : []) {
    if (!isRecord(word)) throw invalidResponse("词不是对象");
    const { text: said, start_time: from, end_time: to } = word;
    if (typeof said !== "string" || said.trim() === "") continue;
    if (typeof from !== "number" || typeof to !== "number" || from < 0 || to < 0) continue;
    timed.push({ text: said, startMs: from, endMs: to });
  }
  const whole = (): ChunkWord[] =>
    text.trim() === "" ? [] : [{ startMs: start, endMs: end, text: text.trim(), punctuation: "" }];
  if (timed.length === 0) return whole();
  const words: ChunkWord[] = [];
  let at = 0;
  for (const word of timed) {
    const found = text.indexOf(word.text, at);
    if (found === -1) return whole();
    const between = text.slice(at, found);
    const last = words.at(-1);
    if (last) last.punctuation += between;
    words.push({
      startMs: word.startMs,
      endMs: word.endMs,
      // What comes before the first word (an opening quote) is part of it.
      text: last ? word.text : `${between.trimStart()}${word.text}`,
      punctuation: "",
    });
    at = found + word.text.length;
  }
  const last = words.at(-1);
  if (last) last.punctuation += text.slice(at).trimEnd();
  return words;
}

/**
 * Words from one chunk's answer, moved to absolute time (`placeWords`). An answer without
 * utterances is a chunk nobody speaks in when it has no text either, and broken when it does.
 * Two utterances in a Latin script meet with a space between them.
 */
export function volcengineWords(
  payload: unknown,
  chunk: { startMs: number; endMs: number },
): Word[] {
  const result = isRecord(payload) && isRecord(payload.result) ? payload.result : null;
  if (result === null) throw invalidResponse("缺少识别结果");
  const { utterances } = result;
  if (!Array.isArray(utterances)) {
    if (typeof result.text === "string" && result.text.trim() !== "") {
      throw invalidResponse("有文本却没有分句");
    }
    return [];
  }
  const words: ChunkWord[] = [];
  for (const utterance of utterances) {
    if (!isRecord(utterance)) throw invalidResponse("分句不是对象");
    const next = utteranceWords(utterance);
    const before = words.at(-1);
    const first = next[0];
    if (before && first && /[!-~]$/.test(before.text + before.punctuation)) {
      if (/^[A-Za-z0-9]/.test(first.text)) before.punctuation += " ";
    }
    words.push(...next);
  }
  return placeWords(words, chunk);
}

/** One chunk of MP3 through recognition. */
export async function transcribeVolcengineChunk(
  ctx: VolcengineContext,
  credentials: Credentials,
  mp3: Uint8Array,
  chunk: { startMs: number; endMs: number },
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<ChunkWords> {
  const payload = await recognize(ctx, credentials, mp3, policy, signal);
  if (payload === null) return { words: [], refused: null };
  return { words: volcengineWords(payload, chunk), refused: null };
}

/**
 * The settings-page test: the test clip through the same recognition a transcript gets, held to
 * the same rules. Returns what was heard; hearing nothing in real speech fails it.
 */
export async function probeVolcengine(
  ctx: VolcengineContext,
  credentials: Credentials,
  speech: { mp3: Uint8Array; durationMs: number },
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<string> {
  const { words } = await transcribeVolcengineChunk(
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
