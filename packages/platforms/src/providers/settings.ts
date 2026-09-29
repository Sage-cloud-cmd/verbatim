import type { ModelList, ProviderSlot, ProviderTestResult } from "@verbatim/contract";
import type { Credentials } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { DASHSCOPE_ASR_MODEL, probeDashscope } from "../asr/dashscope";
import { transcribeWav } from "../asr/openai";
import {
  HttpFailure,
  invalidResponse,
  providerFailure,
  type Stage,
  testFailureReason,
} from "../failures";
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
import { openAiBase, providerLabel, siliconflowSubType } from "./endpoints";

export type SettingsContext = { fetch: Fetch; userAgent: string };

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
): ModelList {
  const clean = [
    ...new Set(ids.filter((id): id is string => typeof id === "string" && MODEL_ID.test(id))),
  ].sort();
  if (narrowed) return { models: clean.slice(0, MAX_MODELS), filtered: true };
  const fits = (id: string) => (slot === "llm" ? !NOT_CHAT_MODEL.test(id) : SPEECH_MODEL.test(id));
  const matching = clean.filter(fits);
  return matching.length > 0
    ? { models: matching.slice(0, MAX_MODELS), filtered: true }
    : { models: clean.slice(0, MAX_MODELS), filtered: false };
}

async function fetchModelIds(
  ctx: SettingsContext,
  base: string,
  subType: string | null,
  credentials: Credentials,
  policy: CallPolicy,
  signal: AbortSignal,
): Promise<unknown[]> {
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

export async function listModels(
  ctx: SettingsContext,
  slot: ProviderSlot,
  credentials: Credentials,
  signal: AbortSignal,
): Promise<ModelList> {
  const stage = stageOf(slot);
  if (stage === "asr" && credentials.provider === "dashscope") {
    return { models: [DASHSCOPE_ASR_MODEL], filtered: true };
  }
  const base = openAiBase(credentials, stage);
  const subType = siliconflowSubType(base, stage);
  try {
    const ids = await fetchModelIds(ctx, base, subType, credentials, probePolicy(), signal);
    return filterModels(slot, ids, subType !== null);
  } catch (error) {
    throw providerFailure(stage, providerLabel(credentials), error);
  }
}

/**
 * The settings-page connection test, answering within 20 seconds. Speech on 百炼: a second of
 * silence through the real upload and recognition. Other speech providers: the model list, or a
 * second of silence when the provider has no `/models`. LLM: a one-token completion.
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
    const base = openAiBase(credentials, stage);
    if (stage === "llm") {
      await probeChat(ctx, base, credentials, policy, signal);
      return { ok: true, modelMissing: false };
    }
    let ids: unknown[];
    try {
      ids = await fetchModelIds(
        ctx,
        base,
        siliconflowSubType(base, stage),
        credentials,
        policy,
        signal,
      );
    } catch (error) {
      const problem = error instanceof HttpFailure ? error.problem : null;
      // A 200 that is not a model list still proves the key reached the provider.
      if (problem?.kind === "invalid") return { ok: true, modelMissing: false };
      const noModelList =
        problem?.kind === "status" && (problem.status === 404 || problem.status === 405);
      if (!noModelList) throw error;
      await transcribeWav(ctx, base, credentials, silenceWav(), policy, signal);
      return { ok: true, modelMissing: false };
    }
    const models = ids.filter((id) => typeof id === "string");
    return { ok: true, modelMissing: models.length > 0 && !models.includes(credentials.model) };
  } catch (error) {
    if (error instanceof JobFailure) {
      if (error.code === "canceled" || error.code === "timed_out") throw error;
      return { ok: false, reason: "unreachable" }; // the typed address is missing or not allowed
    }
    if (error instanceof HttpFailure) return { ok: false, reason: testFailureReason(error) };
    throw error;
  }
}
