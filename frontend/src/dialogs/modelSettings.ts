import type { ModelDraft, ModelMeta } from "../api/modelSettings.ts";
import type { ModelSlot } from "../api/modelSettings.ts";
export type AsrPreset = "dashscope" | "siliconflow" | "custom";
export type AiPreset = "siliconflow" | "bailian" | "deepseek" | "custom";
export type ModelPreset = AsrPreset | AiPreset;
export interface RecommendedModel { id: string; note: string }
export function presetDraft(preset: ModelPreset, slot: ModelSlot = "asr_primary"): ModelDraft {
  if (preset === "dashscope") return { provider: "dashscope", base_url: "https://dashscope.aliyuncs.com", model: "qwen-audio-3.0-asr-flash", key: "" };
  if (preset === "siliconflow") return { provider: "openai_compatible", base_url: "https://api.siliconflow.cn/v1", model: slot === "ai" ? "" : "Qwen/Qwen3-ASR-1.7B", key: "" };
  if (preset === "bailian") return { provider: "openai_compatible", base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "", key: "" };
  if (preset === "deepseek") return { provider: "openai_compatible", base_url: "https://api.deepseek.com", model: "", key: "" };
  return { provider: "openai_compatible", base_url: "", model: "", key: "" };
}
export function draftFromMeta(meta: ModelMeta | null, slot: ModelSlot = "asr_primary"): ModelDraft {
  if (meta) return { provider: meta.provider, base_url: meta.base_url, model: meta.model, key: "" };
  return presetDraft(slot === "asr_primary" ? "dashscope" : "siliconflow", slot);
}
export function presetFor(draft: ModelDraft, slot: ModelSlot = "asr_primary"): ModelPreset {
  if (draft.provider === "dashscope") return "dashscope";
  const base = draft.base_url.replace(/\/+$/, "");
  if (base === "https://api.siliconflow.cn/v1") return "siliconflow";
  if (slot === "ai" && base === "https://dashscope.aliyuncs.com/compatible-mode/v1") return "bailian";
  if (slot === "ai" && base === "https://api.deepseek.com") return "deepseek";
  return "custom";
}
export function recommendedModels(slot: ModelSlot, draft: ModelDraft): RecommendedModel[] {
  if (slot === "ai") return [];
  const preset = presetFor(draft, slot);
  if (preset === "dashscope") return [{ id: "qwen-audio-3.0-asr-flash", note: "英文术语最准" }];
  if (preset === "siliconflow") return [{ id: "Qwen/Qwen3-ASR-1.7B", note: "速度快" }];
  return [];
}
export function savedKeyReusable(draft: ModelDraft, meta: ModelMeta | null): boolean {
  return Boolean(meta?.usable && meta.provider === draft.provider && meta.base_url.replace(/\/+$/, "") === draft.base_url.trim().replace(/\/+$/, ""));
}
export function keyHelpUrl(draft: ModelDraft, slot: ModelSlot): string | null {
  const preset = presetFor(draft, slot);
  if (preset === "dashscope" || preset === "bailian") return "https://help.aliyun.com/zh/model-studio/get-api-key";
  if (preset === "siliconflow") return "https://cloud.siliconflow.cn/account/ak";
  return null;
}
export function keyPlaceholder(meta: ModelMeta | null): string {
  if (meta && !meta.usable) return "已保存的 Key 不可用，请重新填写";
  // 手机宽度下输入框放不下长占位符；「留空不修改」放在输入框下方的说明里。
  return meta ? `已保存 ····${meta.key_hint.slice(-4)}` : "填写 API Key";
}
export function tidyDraft(draft: ModelDraft): ModelDraft {
  return { provider: draft.provider, base_url: draft.provider === "dashscope" ? "https://dashscope.aliyuncs.com" : draft.base_url.trim().replace(/\/+$/, ""), model: draft.model.trim(), key: draft.key.trim() };
}
export function draftProblem(draft: ModelDraft, meta: ModelMeta | null): string | null {
  if (!draft.key && !meta?.usable) return "请填写 API Key。";
  if (!draft.model || !/^[\x20-\x7e]{1,100}$/.test(draft.model)) return "模型名需要 1–100 个可见 ASCII 字符。";
  if (draft.key.length > 512) return "API Key 最多 512 个字符。";
  if (draft.provider !== "dashscope" && !/^https?:\/\//i.test(draft.base_url)) return "接口地址要以 http:// 或 https:// 开头。";
  return null;
}

export function modelCloseAction(dirty: boolean, armed: boolean, _busy = false): "wait" | "arm" | "close" {
  return dirty && !armed ? "arm" : "close";
}
