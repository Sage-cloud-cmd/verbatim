import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ModelList,
  ProviderRefusal,
  ProviderSlot,
  ProviderTestResult,
} from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { DASHSCOPE_ASR_MODEL, DASHSCOPE_BASE, probeDashscope } from "../asr/dashscope";
import { probeElevenlabs } from "../asr/elevenlabs";
import { transcribeWav } from "../asr/openai";
import { probeVolcengine } from "../asr/volcengine";
import { HttpFailure, invalidResponse, type Stage, testFailureReason } from "../failures";
import { probeChat } from "../llm/chat";
import {
  type CallPolicy,
  callProvider,
  type Fetch,
  isRecord,
  parseJson,
  probePolicy,
} from "../net/http";
import { openAiBase, siliconflowSubType, versionedBase } from "./endpoints";

export type SettingsContext = { fetch: Fetch; userAgent: string };

type Listed = Extract<ModelList, { ok: true }>;

/**
 * What the connection test plays to a speech provider: a woman saying 「今天天气很好，我们一起学习
 * 英语。」(3.7 s, made with macOS `say -v Tingting`), as 16 kHz mono MP3 (what transcription sends
 * 百炼, 火山引擎 and ElevenLabs) and WAV (what it sends OpenAI-style providers). Read once, when
 * first needed.
 */
let probeClip: { mp3: Uint8Array; wav: Uint8Array; durationMs: number } | null = null;
function speechClip() {
  probeClip ??= {
    mp3: readFileSync(join(import.meta.dir, "probe-speech.mp3")),
    wav: readFileSync(join(import.meta.dir, "probe-speech.wav")),
    durationMs: 3_711,
  };
  return probeClip;
}

const SPEECH_MODEL = /asr|whisper|transcri|sensevoice|paraformer|stt/i;
const NOT_CHAT_MODEL = /embed|rerank|tts|whisper|asr|image|video|moderation/i;
const MODEL_ID = /^[\x20-\x7e]{1,100}$/;
const MAX_MODELS = 1_000;

function stageOf(slot: ProviderSlot): Stage {
  return slot === "llm" ? "llm" : "asr";
}

/**
 * Model ids for a settings slot: valid ids only, deduplicated and sorted, at most 1000. Speech
 * slots keep speech-looking names, the LLM slot drops embedding/speech/image/… names. When that
 * leaves nothing, everything is returned with `filtered: false`. `narrowed`: the provider already
 * filtered by type (硅基流动 `sub_type`), so names are not second-guessed.
 */
export function filterModels(
  slot: ProviderSlot,
  ids: readonly unknown[],
  narrowed = false,
): Listed {
  const clean = [
    ...new Set(ids.filter((id): id is string => typeof id === "string" && MODEL_ID.test(id))),
  ].sort();
  if (narrowed) return { ok: true, models: clean.slice(0, MAX_MODELS), filtered: true };
  const fits = (id: string) => (slot === "llm" ? !NOT_CHAT_MODEL.test(id) : SPEECH_MODEL.test(id));
  const matching = clean.filter(fits);
  return matching.length > 0
    ? { ok: true, models: matching.slice(0, MAX_MODELS), filtered: true }
    : { ok: true, models: clean.slice(0, MAX_MODELS), filtered: false };
}

function problemOf(error: unknown) {
  return error instanceof HttpFailure ? error.problem : null;
}

/** The address has no OpenAI-style model list: no such route, or a 2xx that is not one. */
function noModelList(error: unknown): boolean {
  const problem = problemOf(error);
  if (problem?.kind === "invalid") return true;
  return problem?.kind === "status" && (problem.status === 404 || problem.status === 405);
}

/** The address does not behave like an OpenAI-style API: a web page, a redirect, no such route. */
function notAnApi(error: unknown): boolean {
  return noModelList(error) || problemOf(error)?.kind === "redirect";
}

/** Nothing answered at all, so there is nothing to learn from that address. */
function noAnswer(error: unknown): boolean {
  const kind = problemOf(error)?.kind;
  return kind === "network" || kind === "timeout" || kind === "deadline";
}

/**
 * Runs `call` at `base`. When a typed OpenAI-compatible address does not behave like an API
 * (people often paste a gateway's homepage), tries once more at the same address plus `/v1`
 * (see `versionedBase`) and reports which base worked. If that second try finds no API either, or
 * no answer, the first error stands: it is about the address the person typed. Any other failure
 * there (401, 429, 5xx…) is the real API speaking and is the one reported. Cancellation passes
 * through unchanged.
 */
async function atApiBase<T>(
  credentials: Credentials,
  base: string,
  call: (base: string) => Promise<T>,
): Promise<{ value: T; base: string }> {
  try {
    return { value: await call(base), base };
  } catch (error) {
    const alternative = notAnApi(error) ? versionedBase(credentials, base) : null;
    if (alternative === null) throw error;
    try {
      return { value: await call(alternative), base: alternative };
    } catch (second) {
      throw notAnApi(second) || noAnswer(second) ? error : second;
    }
  }
}

/**
 * How a settings-page call that failed is answered: provider trouble becomes a reason, with the
 * provider's own words when it gave any, and cancellation, timeouts and bugs are thrown.
 */
function refused(error: unknown): ProviderRefusal {
  if (error instanceof JobFailure) {
    if (error.code === "canceled" || error.code === "timed_out") throw error;
    return { ok: false, reason: "unreachable" }; // the typed address is missing or not allowed
  }
  if (error instanceof HttpFailure) {
    const reason = testFailureReason(error);
    const said = error.providerMessage;
    return said === null ? { ok: false, reason } : { ok: false, reason, providerMessage: said };
  }
  throw error;
}

async function fetchModelIds(
  ctx: SettingsContext,
  base: string,
  stage: Stage,
  credentials: Credentials,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<unknown[]> {
  const subType = siliconflowSubType(base, stage);
  const query = subType ? `?sub_type=${encodeURIComponent(subType)}` : "";
  const payload = parseJson(
    await callProvider({
      fetch: ctx.fetch,
      url: `${base}/models${query}`,
      init: {
        headers: { Authorization: `Bearer ${credentials.apiKey}`, "User-Agent": ctx.userAgent },
      },
      policy,
      signal,
      secret: credentials.apiKey,
    }),
  );
  const data = isRecord(payload) ? payload.data : null;
  if (!Array.isArray(data)) throw invalidResponse();
  return data.map((item) => (isRecord(item) ? item.id : null));
}

/**
 * Speech-only vendors with their own APIs have no model list to ask for: 火山引擎's resource is
 * fixed (the name is only what the setting stores), and ElevenLabs lists speech-synthesis models
 * only. What transcription sends them, offered without a request.
 */
const FIXED_SPEECH_MODELS: Partial<Record<Credentials["provider"], readonly string[]>> = {
  volcengine_speech: ["bigmodel-flash"],
  elevenlabs: ["scribe_v2"],
};

/** Models for a settings slot, answering within 20 seconds. */
export async function listModels(
  ctx: SettingsContext,
  slot: ProviderSlot,
  credentials: Credentials,
  signal: AbortSignal,
): Promise<ModelList> {
  const stage = stageOf(slot);
  const fixed = stage === "asr" ? FIXED_SPEECH_MODELS[credentials.provider] : undefined;
  if (fixed !== undefined) return { ok: true, models: [...fixed], filtered: false };
  if (stage === "asr" && credentials.provider === "dashscope") {
    try {
      const models = await dashscopeSpeechModels(ctx, credentials, probePolicy(), signal);
      return { ok: true, models, filtered: true };
    } catch (error) {
      return refused(error);
    }
  }
  const policy = probePolicy();
  try {
    const typed = openAiBase(credentials, stage);
    const { value: ids, base } = await atApiBase(credentials, typed, (at) =>
      fetchModelIds(ctx, at, stage, credentials, policy, signal),
    );
    const list = filterModels(slot, ids, siliconflowSubType(base, stage) !== null);
    return base === typed ? list : { ...list, baseUrl: base };
  } catch (error) {
    return refused(error);
  }
}

/** 百炼 recognizers that hear a chunk and time every word, which is what transcripts are made of. */
const DASHSCOPE_CHUNK_MODEL = /-asr-flash(?:-\d{4}-\d{2}-\d{2})?$/;

/**
 * 百炼's own list of its speech models (`/api/v1/models?capabilities=ASR`; the OpenAI-compatible
 * list leaves most of them out), narrowed to the kind transcription can use: not whole-file
 * (`-filetrans`), streaming or voice-message models. The suggested default first, then newest
 * name first. Whether one really times its words is for 测试 to show.
 */
async function dashscopeSpeechModels(
  ctx: SettingsContext,
  credentials: Credentials,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<string[]> {
  const found: string[] = [];
  for (let page = 1; page <= 5; page++) {
    const payload = parseJson(
      await callProvider({
        fetch: ctx.fetch,
        url: `${DASHSCOPE_BASE}/api/v1/models?capabilities=ASR&page_size=50&page_no=${page}`,
        init: {
          headers: { Authorization: `Bearer ${credentials.apiKey}`, "User-Agent": ctx.userAgent },
        },
        policy,
        signal,
        secret: credentials.apiKey,
      }),
    );
    const output = isRecord(payload) && isRecord(payload.output) ? payload.output : null;
    if (output === null || !Array.isArray(output.models)) throw invalidResponse("没有模型列表");
    for (const model of output.models) {
      const id = isRecord(model) ? model.model : null;
      if (typeof id === "string" && MODEL_ID.test(id)) found.push(id);
    }
    if (output.models.length < 50) break;
  }
  const usable = [...new Set(found.filter((id) => DASHSCOPE_CHUNK_MODEL.test(id)))];
  return usable.sort((a, b) =>
    a === DASHSCOPE_ASR_MODEL ? -1 : b === DASHSCOPE_ASR_MODEL ? 1 : b.localeCompare(a),
  );
}

/**
 * Speech providers other than 百炼: the test clip through the real recognition, which must come
 * back with text. A model list proves little (it usually answers with no balance at all). Returns
 * what was heard.
 */
async function probeSpeech(
  ctx: SettingsContext,
  base: string,
  credentials: Credentials,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<string> {
  const heard = (
    await transcribeWav(ctx, base, credentials, speechClip().wav, policy, signal)
  ).text.trim();
  if (heard === "") throw invalidResponse("测试语音没有识别出文字");
  return heard.slice(0, 200);
}

/**
 * The settings-page connection test, answering within 20 seconds. Each one is a real, billed call
 * that has to give a real answer, so what fails later in a transcript or notes fails here first:
 * speech hears a few seconds of real speech (on 百炼 with every word timed, as transcripts need),
 * the notes model writes a short reply. What was heard or replied is returned for the page to show.
 */
export async function testProvider(
  ctx: SettingsContext,
  slot: ProviderSlot,
  credentials: Credentials,
  signal: AbortSignal,
): Promise<ProviderTestResult> {
  const stage = stageOf(slot);
  const policy = probePolicy();
  try {
    if (stage === "asr" && credentials.provider === "dashscope") {
      const heard = await probeDashscope(ctx, credentials, speechClip(), policy, signal);
      // It heard the clip with every word timed, so this model is one transcripts can use.
      return { ok: true, modelMissing: false, heard };
    }
    if (stage === "asr" && credentials.provider === "volcengine_speech") {
      const heard = await probeVolcengine(ctx, credentials, speechClip(), policy, signal);
      return { ok: true, modelMissing: false, heard };
    }
    if (stage === "asr" && credentials.provider === "elevenlabs") {
      const heard = await probeElevenlabs(ctx, credentials, speechClip(), policy, signal);
      return { ok: true, modelMissing: false, heard };
    }
    const typed = openAiBase(credentials, stage);
    const { value: heard, base } = await atApiBase(credentials, typed, (at) =>
      stage === "asr"
        ? probeSpeech(ctx, at, credentials, policy, signal)
        : probeChat(ctx, at, credentials, policy, signal),
    );
    // It answered with this very model, so the model is there whatever a list would say.
    const modelMissing = false;
    return base === typed
      ? { ok: true, modelMissing, heard }
      : { ok: true, modelMissing, heard, baseUrl: base };
  } catch (error) {
    return refused(error);
  }
}
