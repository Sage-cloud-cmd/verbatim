import type { Credentials } from "@verbatim/core";
import { hostOwner, JobFailure, vendorOf } from "@verbatim/core";
import type { Stage } from "../failures";
import { checkBaseUrl } from "../net/url-safety";

export const SILICONFLOW_BASE = "https://api.siliconflow.cn/v1";
/** 百炼's OpenAI-compatible endpoint, used when 百炼 is chosen as the LLM. */
export const DASHSCOPE_COMPATIBLE_BASE = "https://dashscope.aliyuncs.com/compatible-mode/v1";

const LABELS = {
  dashscope: "百炼",
  siliconflow: "硅基流动",
  openai_compatible: "接口",
  volcengine_speech: "火山引擎",
  elevenlabs: "ElevenLabs",
} as const;

/**
 * How failures name the provider, e.g. "百炼返回 HTTP 401". An address that is a listed vendor's,
 * or on a vendor's own domain, goes by the vendor's name; any other typed address is "接口".
 */
export function providerLabel(credentials: Credentials): string {
  if (credentials.provider !== "openai_compatible") return LABELS[credentials.provider];
  return vendorOf(credentials)?.name ?? hostOwner(credentials.baseUrl) ?? LABELS.openai_compatible;
}

/**
 * Base URL for OpenAI-style calls. Named providers have fixed ones; a typed one is checked again
 * right before the key is sent, whatever was checked when it was saved. The speech-only vendors
 * with APIs of their own have none.
 */
export function openAiBase(credentials: Credentials, stage: Stage): string {
  if (credentials.provider === "siliconflow") return SILICONFLOW_BASE;
  if (credentials.provider === "dashscope") return DASHSCOPE_COMPATIBLE_BASE;
  if (credentials.provider === "volcengine_speech" || credentials.provider === "elevenlabs") {
    // Speech-only, with APIs of their own: the key never goes to an OpenAI-style address.
    throw new JobFailure(
      `${stage}_not_configured`,
      `${LABELS[credentials.provider]}只能用于语音识别`,
    );
  }
  if (!credentials.baseUrl) throw new JobFailure(`${stage}_not_configured`, "没有填写接口地址");
  const checked = checkBaseUrl(credentials.baseUrl);
  if (!checked.ok) throw new JobFailure(`${stage}_failed`, `接口地址不可用：${checked.reason}`);
  return checked.base;
}

/**
 * Where a typed OpenAI-compatible API may really live when its address answered like a web page:
 * the same address plus `/v1`. Null for named providers (their bases are fixed) and for addresses
 * already ending in a version segment (`/v1`, `/v4`, `/v1beta`). It stays on the same host and
 * only extends the path, so the key only ever goes to a sub-path of what the person typed.
 */
export function versionedBase(credentials: Credentials, base: string): string | null {
  if (credentials.provider !== "openai_compatible") return null;
  if (/\/v\d+[a-z0-9]*$/i.test(new URL(base).pathname)) return null;
  return `${base}/v1`;
}

/**
 * 硅基流动's unfiltered model list may lack speech models; its `sub_type` narrows it per slot.
 * Also applies when someone typed 硅基流动's address as an OpenAI-compatible endpoint.
 */
export function siliconflowSubType(base: string, stage: Stage): string | null {
  if (base !== SILICONFLOW_BASE) return null;
  return stage === "llm" ? "chat" : "speech-to-text";
}
