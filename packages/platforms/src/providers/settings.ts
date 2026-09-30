import type {
  ModelList,
  ProviderRefusal,
  ProviderSlot,
  ProviderTestResult,
} from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { DASHSCOPE_ASR_MODEL, probeDashscope } from "../asr/dashscope";
import { transcribeWav } from "../asr/openai";
import { HttpFailure, invalidResponse, type Stage, testFailureReason } from "../failures";
import { probeChat } from "../llm/chat";
import { silenceWav } from "../media/wav";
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

/** Models for a settings slot, answering within 20 seconds. */
export async function listModels(
  ctx: SettingsContext,
  slot: ProviderSlot,
  credentials: Credentials,
  signal: AbortSignal,
): Promise<ModelList> {
  const stage = stageOf(slot);
  if (stage === "asr" && credentials.provider === "dashscope") {
    return { ok: true, models: [DASHSCOPE_ASR_MODEL], filtered: true };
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

/**
 * Speech providers other than 百炼: the model list, or a second of silence through the real
 * recognition when the address has no model list (404/405) or answers it with something else.
 * A web page answering 200 proves nothing about the key. Returns whether the model is missing.
 */
async function probeSpeech(
  ctx: SettingsContext,
  base: string,
  credentials: Credentials,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<boolean> {
  let ids: unknown[];
  try {
    ids = await fetchModelIds(ctx, base, "asr", credentials, policy, signal);
  } catch (error) {
    if (!noModelList(error)) throw error;
    await transcribeWav(ctx, base, credentials, silenceWav(), policy, signal);
    return false;
  }
  const models = ids.filter((id) => typeof id === "string");
  return models.length > 0 && !models.includes(credentials.model);
}

/**
 * The settings-page connection test, answering within 20 seconds. Speech on 百炼: a second of
 * silence through the real upload and recognition. Other speech providers: see `probeSpeech`.
 * LLM: a one-token completion.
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
      await probeDashscope(ctx, credentials, silenceWav(), policy, signal);
      return { ok: true, modelMissing: credentials.model !== DASHSCOPE_ASR_MODEL };
    }
    const typed = openAiBase(credentials, stage);
    const { value: modelMissing, base } = await atApiBase(credentials, typed, async (at) => {
      if (stage === "asr") return probeSpeech(ctx, at, credentials, policy, signal);
      await probeChat(ctx, at, credentials, policy, signal);
      return false;
    });
    return base === typed ? { ok: true, modelMissing } : { ok: true, modelMissing, baseUrl: base };
  } catch (error) {
    return refused(error);
  }
}
