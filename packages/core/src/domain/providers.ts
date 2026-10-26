import type { ProviderDraft, ProviderKind, ProviderSlot } from "@verbatim/contract";
import { DomainError } from "../ports/library";

/** Named providers have fixed endpoints; only `openai_compatible` needs (and keeps) a base URL. */
export function effectiveBaseUrl(draft: Pick<ProviderDraft, "provider" | "baseUrl">) {
  if (draft.provider !== "openai_compatible") return null;
  if (!draft.baseUrl) throw new DomainError("validation_failed", "OpenAI 兼容接口需要填写接口地址");
  return draft.baseUrl.replace(/\/+$/, "");
}

/** The draft's own key, or the key stored in `slot` (the slot being edited, or one it borrows from). */
export type KeySource = { from: "draft" } | { from: "stored"; slot: ProviderSlot };

/**
 * Which key a draft for `slot` runs with, in this order: the one typed into it; the one stored in
 * the slot itself; the one stored in the slot `keyFrom` names (one key per vendor: the same vendor
 * in another slot is not pasted again). A stored key counts only while the slot holding it was
 * stored for exactly the draft's provider and base URL, so a stored key is never sent to a
 * different endpoint. `storedIn` answers for the slots of the one person asking.
 */
export function keySource(
  slot: ProviderSlot,
  draft: Pick<ProviderDraft, "provider" | "baseUrl" | "apiKey" | "keyFrom">,
  storedIn: (
    slot: ProviderSlot,
  ) => { provider: ProviderKind; baseUrl: string | null } | null | undefined,
): KeySource {
  if (draft.apiKey !== undefined) return { from: "draft" };
  const baseUrl = effectiveBaseUrl(draft);
  const holdsKey = (candidate: ProviderSlot) => {
    const stored = storedIn(candidate);
    return stored != null && stored.provider === draft.provider && stored.baseUrl === baseUrl;
  };
  if (holdsKey(slot)) return { from: "stored", slot };
  if (draft.keyFrom !== undefined && holdsKey(draft.keyFrom))
    return { from: "stored", slot: draft.keyFrom };
  throw new DomainError("validation_failed", "请填写 Key");
}

/**
 * The address somebody typed for an OpenAI-style API, as the URL they mean, or null when it is
 * not an address. People write it the way it is said, without `https://`; every such API is
 * served over https, so that is what goes in front. A scheme that was typed stays as it is.
 * Without one the text must at least name a host with a dot in it: a key pasted into the wrong
 * field is not sent anywhere as an address.
 */
export function typedBaseUrl(typed: string): string | null {
  const text = typed.trim();
  const schemed = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  const url = schemed ? text : `https://${text.replace(/^\/+/, "")}`;
  try {
    const { hostname } = new URL(url);
    return schemed || hostname.includes(".") ? url : null;
  } catch {
    return null;
  }
}

/** The last four characters, or nothing for keys too short to hint at safely. */
export function keyHint(apiKey: string): string | null {
  return apiKey.length >= 12 ? apiKey.slice(-4) : null;
}

/** What a settings slot is for: the two speech slots choose from one list, the LLM slot from another. */
export type VendorUse = "asr" | "llm";

/**
 * A company whose key people paste into settings. Nearly all of them speak the OpenAI-style API, so
 * a vendor is only a name for a provider kind plus, for `openai_compatible`, its fixed address:
 * choosing one saves exactly what typing that address would. Nothing about a vendor is stored.
 */
export type Vendor = {
  id: string;
  name: string;
  provider: ProviderKind;
  /** Where its OpenAI-style API lives; null for the kinds whose endpoints the server knows. */
  baseUrl: string | null;
  uses: readonly VendorUse[];
  /**
   * The model a new setting starts from, where this site has one it has used with the vendor and
   * found right; the person may change it, and 「测试」 still checks what is there.
   */
  model?: Partial<Record<VendorUse, string>>;
  /** What the speech catalog says about it; present on every vendor offered for speech. */
  speech?: SpeechTraits;
};

/**
 * How a speech vendor's transcript comes out, as the catalog's tags say it. `timing`: what the
 * time next to each sentence rests on with the starting model — every word timed by the vendor,
 * each sentence timed by the vendor, or spread evenly over the piece of audio by this site.
 * `tested`: this site has transcribed with it using a real key; until then the catalog says
 * 未实测. `region`: which group of the catalog it is listed under.
 */
export type SpeechTraits = {
  timing: "word" | "sentence" | "estimated";
  speakers: boolean;
  tested: boolean;
  region: "cn" | "intl";
  /** One or two short plain words more (快、便宜), at most a few characters each. */
  notes?: readonly string[];
};

const openAiStyle = (
  id: string,
  name: string,
  baseUrl: string,
  uses: readonly VendorUse[],
  extra: Pick<Vendor, "model" | "speech"> = {},
) => ({ id, name, provider: "openai_compatible", baseUrl, uses, ...extra }) satisfies Vendor;

/**
 * In menu order. Every address was asked for its model list without a key on 2026-10-10 and
 * answered as an API (401 JSON, or the list itself). Speech is offered where the vendor has
 * `/audio/transcriptions`, and for the two speech-only vendors with their own APIs (both
 * answered from the server as APIs, without a key, on 2026-10-26).
 */
export const VENDORS: readonly Vendor[] = [
  {
    id: "dashscope",
    name: "阿里云百炼",
    provider: "dashscope",
    baseUrl: null,
    uses: ["asr", "llm"],
    // Speech: the one model 百炼's speech API takes. Notes: what the site's owner writes them with
    // (2026-10: as good as 3.8-flash thinking, in 20 to 35 seconds instead of minutes).
    model: { asr: "qwen-audio-3.1-asr-flash", llm: "qwen3.8-max" },
    speech: { timing: "word", speakers: true, tested: true, region: "cn", notes: ["推荐"] },
  },
  {
    id: "siliconflow",
    name: "硅基流动",
    provider: "siliconflow",
    baseUrl: null,
    uses: ["asr", "llm"],
    // The fastest speech model measured there, and accurate enough to stand in for 百炼.
    model: { asr: "Qwen/Qwen3-ASR-1.7B" },
    // Its transcription API returns text only (no format or timestamp options, docs 2026-10).
    speech: {
      timing: "estimated",
      speakers: false,
      tested: true,
      region: "cn",
      notes: ["快、便宜"],
    },
  },
  {
    id: "volcengine_speech",
    name: "火山引擎豆包语音",
    provider: "volcengine_speech",
    baseUrl: null,
    uses: ["asr"],
    // 大模型录音文件识别极速版: one request per piece, every character timed. No model to choose:
    // the resource is fixed, so this name is what the setting stores.
    model: { asr: "bigmodel-flash" },
    speech: { timing: "word", speakers: false, tested: false, region: "cn" },
  },
  openAiStyle("deepseek", "DeepSeek", "https://api.deepseek.com/v1", ["llm"]),
  openAiStyle("volcengine", "火山方舟（豆包）", "https://ark.cn-beijing.volces.com/api/v3", [
    "llm",
  ]),
  openAiStyle("zhipu", "智谱", "https://open.bigmodel.cn/api/paas/v4", ["llm"]),
  openAiStyle("moonshot", "月之暗面 Kimi", "https://api.moonshot.cn/v1", ["llm"]),
  openAiStyle("hunyuan", "腾讯混元", "https://api.hunyuan.cloud.tencent.com/v1", ["llm"]),
  // Speech: whisper-1 is the one OpenAI model that times its sentences (verbose_json); the newer
  // gpt-4o transcribers return text only.
  openAiStyle("openai", "OpenAI", "https://api.openai.com/v1", ["asr", "llm"], {
    model: { asr: "whisper-1" },
    speech: { timing: "sentence", speakers: false, tested: false, region: "intl" },
  }),
  openAiStyle("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", ["llm"]),
  openAiStyle("groq", "Groq", "https://api.groq.com/openai/v1", ["asr", "llm"], {
    model: { asr: "whisper-large-v3-turbo" },
    speech: { timing: "sentence", speakers: false, tested: false, region: "intl", notes: ["很快"] },
  }),
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    provider: "elevenlabs",
    baseUrl: null,
    uses: ["asr"],
    model: { asr: "scribe_v2" },
    speech: { timing: "word", speakers: false, tested: false, region: "intl" },
  },
  openAiStyle("xai", "xAI", "https://api.x.ai/v1", ["llm"]),
];

/**
 * What the catalog says about a typed OpenAI-style address: only text comes back, and this site
 * spreads it over each piece of audio.
 */
export const TYPED_SPEECH: SpeechTraits = {
  timing: "estimated",
  speakers: false,
  tested: false,
  region: "intl",
};

/** The vendors a slot of that use chooses from, in menu order. */
export function vendorsFor(use: VendorUse): Vendor[] {
  return VENDORS.filter((vendor) => vendor.uses.includes(use));
}

/**
 * Which vendor a setting belongs to, or null for an address somebody typed. A typed address that
 * is a listed vendor's, character for character (slashes at the end aside), is that vendor: the
 * same comparison that decides whether a stored key may be reused.
 */
export function vendorOf(setting: {
  provider: ProviderKind;
  baseUrl: string | null;
}): Vendor | null {
  if (setting.provider !== "openai_compatible") {
    return VENDORS.find((vendor) => vendor.provider === setting.provider) ?? null;
  }
  const base = setting.baseUrl?.replace(/\/+$/, "");
  if (!base) return null;
  return VENDORS.find((vendor) => vendor.baseUrl === base) ?? null;
}

/**
 * Hosts that belong to a listed vendor without being its public address: a dedicated or regional
 * endpoint is still that vendor's (百炼 hands every workspace its own `*.maas.aliyuncs.com`).
 */
const HOST_OWNERS: readonly (readonly [RegExp, string])[] = [
  [/(^|\.)aliyuncs\.com$/, "阿里云百炼"],
  [/(^|\.)siliconflow\.(cn|com)$/, "硅基流动"],
  [/(^|\.)deepseek\.com$/, "DeepSeek"],
  [/(^|\.)volces\.com$/, "火山方舟（豆包）"],
];

/** Whose API a typed address is, where its host says so; null for anyone else's. */
export function hostOwner(baseUrl: string | null): string | null {
  let host: string;
  try {
    host = new URL(baseUrl ?? "").hostname.toLowerCase();
  } catch {
    return null;
  }
  return HOST_OWNERS.find(([pattern]) => pattern.test(host))?.[1] ?? null;
}

/**
 * The OpenAI-style addresses and models documented (2026-10) to answer
 * `response_format=verbose_json` with `timestamp_granularities[]=segment`: OpenAI's whisper-1 (its
 * gpt-4o transcribers take `json` only) and Groq's whisper-large-v3 and -turbo. Exactly these:
 * anyone else may answer extra fields with a 400, so they are sent nothing but `model` and `file`.
 */
const TIMED_WHISPER: Readonly<Record<string, readonly string[]>> = {
  "https://api.openai.com/v1": ["whisper-1"],
  "https://api.groq.com/openai/v1": ["whisper-large-v3", "whisper-large-v3-turbo"],
};

/** Whether this OpenAI-style base (no trailing slash) and model time their own sentences. */
export function timesSentences(base: string, model: string): boolean {
  return Object.hasOwn(TIMED_WHISPER, base) && (TIMED_WHISPER[base]?.includes(model) ?? false);
}

/**
 * What the time next to each sentence will rest on for this speech setting, model included: a
 * listed vendor's own timing, except that an OpenAI-style one times sentences only with the
 * models in `TIMED_WHISPER` and is spread evenly with any other.
 */
export function speechTiming(setting: {
  provider: ProviderKind;
  baseUrl: string | null;
  model: string;
}): SpeechTraits["timing"] {
  if (setting.provider === "openai_compatible") {
    const base = setting.baseUrl?.replace(/\/+$/, "") ?? "";
    return timesSentences(base, setting.model.trim()) ? "sentence" : "estimated";
  }
  return vendorOf(setting)?.speech?.timing ?? "estimated";
}
