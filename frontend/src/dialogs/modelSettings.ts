import type { ModelDraft, ModelMeta } from "../api/modelSettings.ts";
export type AsrPreset = "dashscope" | "siliconflow" | "custom";
export function presetDraft(preset: AsrPreset): ModelDraft {
  if (preset === "dashscope") return { provider: "dashscope", base_url: "https://dashscope.aliyuncs.com", model: "qwen-audio-3.0-asr-flash", key: "" };
  if (preset === "siliconflow") return { provider: "openai_compatible", base_url: "https://api.siliconflow.cn/v1", model: "Qwen/Qwen3-ASR-1.7B", key: "" };
  return { provider: "openai_compatible", base_url: "", model: "", key: "" };
}
export function draftFromMeta(meta: ModelMeta | null, ai = false): ModelDraft {
  return meta ? { provider: meta.provider, base_url: meta.base_url, model: meta.model, key: "" } : presetDraft(ai ? "custom" : "dashscope");
}
export function presetFor(draft: ModelDraft): AsrPreset {
  if (draft.provider === "dashscope") return "dashscope";
  return draft.base_url.replace(/\/+$/, "") === "https://api.siliconflow.cn/v1" ? "siliconflow" : "custom";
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

export function modelCloseAction(dirty: boolean, armed: boolean, busy: boolean): "wait" | "arm" | "close" {
  if (busy) return "wait";
  return dirty && !armed ? "arm" : "close";
}
