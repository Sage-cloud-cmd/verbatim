import type { Credentials } from "@verbatim/core";
import { classifyProblem, HttpFailure, invalidResponse, isRetryable } from "../failures";
import {
  type CallPolicy,
  callProvider,
  type Fetch,
  isRecord,
  parseJson,
  withRetry,
} from "../net/http";
import { type TokenUsage, usageOf } from "../usage";
import type { Word } from "./sentences";

/** 阿里云百炼 native API. The model below returns per-word timestamps. */
export const DASHSCOPE_BASE = "https://dashscope.aliyuncs.com";
export const DASHSCOPE_ASR_MODEL = "qwen-audio-3.1-asr-flash";
/**
 * Longest chunk sent in one request. 百炼 takes up to 5 minutes, but a request lasts about a sixth
 * of its audio whatever else is going on, so shorter chunks side by side finish sooner: at 280 s a
 * 6-minute video waited 47 s for its one long chunk, at 120 s 20 s, and at 60 s about 10 s, with
 * the lanes (`VERBATIM_ASR_CONCURRENCY`) to send them all at once. Chunks are cut at silences, so a
 * shorter limit adds cuts but none in the middle of a word.
 */
export const DASHSCOPE_MAX_CHUNK_MS = 60_000;
/**
 * How long the first try of a chunk waits for its answer: half the chunk's length, at least 20 s,
 * about three times what a chunk usually takes. A request that hangs (seen on the server as whole
 * transcriptions finishing a minute late) is sent again then; the retries wait the full minute.
 */
export function firstTryMs(chunk: { startMs: number; endMs: number }): number {
  return Math.max(20_000, Math.round((chunk.endMs - chunk.startMs) / 2));
}
/**
 * The last words of a chunk may end a little past it (about 0.1 s of MP3 padding in practice).
 * Up to this much is clamped to the chunk end; more is a broken response.
 */
const END_SLACK_MS = 500;
/**
 * How far a word may start before the word ahead of it ends and still be taken as the next word:
 * it is moved to start where that one ends. Word boundaries are where alignment wavers, by tens of
 * milliseconds, and half a second is still less than a spoken syllable or two (the same slack the
 * chunk's end gets). A word that starts further back than that is out of order: the times are not
 * to be trusted, and the whole answer is refused.
 */
const OVERLAP_SLACK_MS = 500;

export type DashscopeContext = { fetch: Fetch; userAgent: string };

/** The key, for requests to `DASHSCOPE_BASE` only. */
export function authHeaders(
  ctx: DashscopeContext,
  credentials: Credentials,
): Record<string, string> {
  return { Authorization: `Bearer ${credentials.apiKey}`, "User-Agent": ctx.userAgent };
}

/**
 * An address 百炼 handed back (an upload host, a result link): https on `*.aliyuncs.com` with no
 * credentials, port or fragment, and no query unless `query` allows one (signed links carry their
 * signature there). Anything else is a broken response and is never contacted.
 */
export function aliyunUrl(value: unknown, { query = false } = {}): string {
  if (typeof value !== "string") throw invalidResponse();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidResponse();
  }
  const valid =
    url.protocol === "https:" &&
    url.hostname.endsWith(".aliyuncs.com") &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    (query || url.search === "") &&
    url.hash === "";
  if (!valid) throw invalidResponse();
  return url.toString();
}

/**
 * Uploads audio to 百炼's temporary OSS space and returns its `oss://` address, usable only with
 * `model` (the policy binds the file to the model it was asked for). The key goes only to the
 * policy request; the OSS upload is authorised by the policy's signature. The object gets a random
 * name, a new one for each attempt: no filename, title or user id leaves the server.
 */
export async function upload(
  ctx: DashscopeContext,
  credentials: Credentials,
  model: string,
  audio: Uint8Array,
  format: "mp3" | "wav",
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<string> {
  const policyUrl = `${DASHSCOPE_BASE}/api/v1/uploads?action=getPolicy&model=${encodeURIComponent(model)}`;
  const payload = parseJson(
    await callProvider({
      fetch: ctx.fetch,
      url: policyUrl,
      init: { headers: authHeaders(ctx, credentials) },
      policy,
      signal,
      secret: credentials.apiKey,
    }),
  );
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : {};
  const fields = [
    "policy",
    "signature",
    "upload_dir",
    "oss_access_key_id",
    "x_oss_object_acl",
    "x_oss_forbid_overwrite",
  ] as const;
  const value = (name: (typeof fields)[number]) => {
    const field = data[name];
    if (typeof field !== "string" || field === "") throw invalidResponse();
    return field;
  };
  if (value("x_oss_object_acl") !== "private") throw invalidResponse();
  const host = aliyunUrl(data.upload_host);
  const dir = value("upload_dir").replace(/\/+$/, "");
  const signed: [string, string][] = [
    ["OSSAccessKeyId", value("oss_access_key_id")],
    ["Signature", value("signature")],
    ["policy", value("policy")],
    ["x-oss-object-acl", value("x_oss_object_acl")],
    ["x-oss-forbid-overwrite", value("x_oss_forbid_overwrite")],
  ];
  const type = format === "mp3" ? "audio/mpeg" : "audio/wav";
  let key = "";
  // Every attempt stores under a name of its own. The policy forbids overwriting, so if an
  // attempt was stored and only its answer got lost, a retry under the same name is refused
  // (`409 FileAlreadyExists`) and the upload would fail although the file is there.
  await withRetry(
    { attempts: policy.attempts, delaysMs: policy.delaysMs, signal, retryable: isRetryable },
    () => {
      const name = `${crypto.randomUUID().replaceAll("-", "")}.${format}`;
      key = `${dir}/${name}`;
      const form = new FormData();
      for (const [field, text] of signed) form.append(field, text);
      form.append("key", key);
      form.append("success_action_status", "200");
      // OSS requires the file to be the last field.
      form.append("file", new Blob([audio], { type }), name);
      return callProvider({
        fetch: ctx.fetch,
        url: host,
        init: { method: "POST", body: form, headers: { "User-Agent": ctx.userAgent } },
        policy: { ...policy, attempts: 1 },
        signal,
        secret: credentials.apiKey,
      });
    },
  );
  return `oss://${key}`;
}

async function recognize(
  ctx: DashscopeContext,
  credentials: Credentials,
  resource: string,
  format: "mp3" | "wav",
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<unknown> {
  // An `oss://` upload has to be resolved by 百炼; audio sent inline (a data URI) needs no help.
  const resolve: Record<string, string> = resource.startsWith("oss://")
    ? { "X-DashScope-OssResourceResolve": "enable" }
    : {};
  const body = JSON.stringify({
    model: credentials.model,
    input: {
      messages: [
        { role: "user", content: [{ type: "input_audio", input_audio: { data: resource } }] },
      ],
    },
    parameters: { format, sample_rate: "16000" },
  });
  return parseJson(
    await callProvider({
      fetch: ctx.fetch,
      url: `${DASHSCOPE_BASE}/api/v1/services/aigc/multimodal-generation/generation`,
      init: {
        method: "POST",
        body,
        headers: {
          ...authHeaders(ctx, credentials),
          "Content-Type": "application/json",
          "X-DashScope-SSE": "disable",
          ...resolve,
        },
      },
      policy,
      signal,
      secret: credentials.apiKey,
    }),
  );
}

/**
 * Words from one chunk's response, moved to absolute time. Word times (ms, relative to the chunk)
 * never go backwards in what comes out: a word that starts up to `OVERLAP_SLACK_MS` before the one
 * ahead of it ends is moved up to that end, and further back is a broken response. Ends up to
 * `END_SLACK_MS` past the chunk are clamped to it. No words and no text is a chunk nobody speaks
 * in (music, applause, room tone), however long it is; text without words is a broken response.
 */
export function wordsFromResponse(
  payload: unknown,
  chunk: { startMs: number; endMs: number },
): Word[] {
  const output = isRecord(payload) && isRecord(payload.output) ? payload.output : null;
  const sentence = output && isRecord(output.sentence) ? output.sentence : null;
  const words = sentence?.words;
  if (output === null || typeof output.text !== "string" || !Array.isArray(words)) {
    throw invalidResponse("缺少文本或词列表");
  }
  if (words.length === 0 && output.text.trim() !== "") throw invalidResponse("有文本却没有词");
  const durationMs = chunk.endMs - chunk.startMs;
  const result: Word[] = [];
  let previous = 0;
  for (const word of words) {
    if (!isRecord(word)) throw invalidResponse("词不是对象");
    const { begin_time: begin, end_time: end, text, punctuation } = word;
    // JSON numbers are always finite; anything else is not a time.
    if (typeof begin !== "number" || typeof end !== "number") {
      throw invalidResponse("词时间不是数字");
    }
    if (begin < previous - OVERLAP_SLACK_MS) throw invalidResponse("词开始早于上一个词结束");
    if (end < begin) throw invalidResponse("词结束早于开始");
    if (end > durationMs + END_SLACK_MS) throw invalidResponse("词结束超出本段");
    if (typeof text !== "string" || typeof punctuation !== "string") {
      throw invalidResponse("词缺少文字或标点");
    }
    // A word that lies inside the one ahead of it altogether keeps no length of its own.
    const from = Math.max(begin, previous);
    const to = Math.max(end, from);
    result.push({
      startMs: chunk.startMs + Math.round(Math.min(from, durationMs)),
      endMs: chunk.startMs + Math.round(Math.min(to, durationMs)),
      text,
      punctuation,
    });
    previous = to;
  }
  return result;
}

/**
 * 百炼's answer to audio it hears no voice in (a second of silence, for one): `400 CLIENT_ERROR`.
 * It says the same to a request it will not take for another reason, so one such answer means
 * "nobody speaks here" only next to other chunks of the same audio that did come with words.
 */
function heardNoVoice(error: unknown): error is HttpFailure {
  const problem = error instanceof HttpFailure ? error.problem : null;
  return problem?.kind === "status" && problem.status === 400 && problem.code === "CLIENT_ERROR";
}

/**
 * What one chunk came to: its words, or none. `refused` is 百炼's `400 CLIENT_ERROR` when that
 * is why there are none (see `heardNoVoice`), kept for the caller to fail with if no chunk of the
 * audio has words. `usage` is what the answer said it cost: null when it said nothing, absent for
 * a recognizer that never says.
 */
export type ChunkWords = { words: Word[]; refused: HttpFailure | null; usage?: TokenUsage | null };

/** MP3 as a data URI, which the `-asr-flash` models take in place of an address. */
export function inlineMp3(mp3: Uint8Array): string {
  return `data:audio/mpeg;base64,${Buffer.from(mp3).toString("base64")}`;
}

/**
 * Whether 百炼 may have turned down audio sent inline as such: a 400 or 413 that is neither "no
 * voice here" nor about the account (`Arrearage` and the like). The same audio is then sent once
 * more through an upload, as before inline audio was used, so a model that does not take data
 * URIs still transcribes, only slower. Audio 百炼 cannot use at all is refused twice.
 */
function inlineRefused(error: unknown): boolean {
  const problem = error instanceof HttpFailure ? error.problem : null;
  return (
    problem?.kind === "status" &&
    (problem.status === 400 || problem.status === 413) &&
    classifyProblem(problem) === "invalid" &&
    !heardNoVoice(error)
  );
}

/**
 * The audio recognised: sent inline in the request, one round trip instead of the three an upload
 * takes (asking for a policy, storing the file, recognising it); through an upload only if 百炼
 * turns the inline audio down.
 */
async function recognizeMp3(
  ctx: DashscopeContext,
  credentials: Credentials,
  mp3: Uint8Array,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<unknown> {
  try {
    return await recognize(ctx, credentials, inlineMp3(mp3), "mp3", policy, signal);
  } catch (error) {
    if (!inlineRefused(error)) throw error;
  }
  const resource = await upload(ctx, credentials, credentials.model, mp3, "mp3", policy, signal);
  return recognize(ctx, credentials, resource, "mp3", policy, signal);
}

/** One chunk of MP3 recognised (see `recognizeMp3`). */
export async function transcribeDashscopeChunk(
  ctx: DashscopeContext,
  credentials: Credentials,
  mp3: Uint8Array,
  chunk: { startMs: number; endMs: number },
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<ChunkWords> {
  let payload: unknown;
  try {
    payload = await recognizeMp3(
      ctx,
      credentials,
      mp3,
      { ...policy, firstHeadersMs: firstTryMs(chunk) },
      signal,
    );
  } catch (error) {
    if (heardNoVoice(error)) return { words: [], refused: error };
    throw error;
  }
  return { words: wordsFromResponse(payload, chunk), refused: null, usage: usageOf(payload) };
}

/**
 * The settings-page test: a few seconds of real speech (MP3, as transcription sends) through the
 * same recognition a transcript gets, held to the same rules (every word timed). Returns
 * what was heard. Silence would prove little: 百炼 can turn it away before running the model, so an
 * account in arrears or a model that no longer times its words would pass.
 */
export async function probeDashscope(
  ctx: DashscopeContext,
  credentials: Credentials,
  speech: { mp3: Uint8Array; durationMs: number },
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<string> {
  const payload = await recognizeMp3(ctx, credentials, speech.mp3, policy, signal);
  const words = wordsFromResponse(payload, { startMs: 0, endMs: speech.durationMs });
  const heard = words
    .map((word) => word.text + word.punctuation)
    .join("")
    .trim();
  if (heard === "") throw invalidResponse("测试语音没有识别出文字");
  return heard.slice(0, 200);
}
