import { api, ApiError } from "./client.ts";
export type ModelSlot = "asr_primary" | "asr_backup" | "ai";
export interface ModelMeta { provider: string; base_url: string; model: string; key_hint: string; usable: boolean }
export interface ModelDraft { provider: string; base_url: string; model: string; key: string }
export interface ModelSettings { asr_primary: ModelMeta | null; asr_backup: ModelMeta | null; ai: ModelMeta | null; shared_ai_available: boolean }
export interface ModelTestResult { ok: boolean; model_missing?: boolean; kind?: string; code?: string | number; message?: string }
export interface ModelListResult { models: string[]; filtered: boolean }
export function fetchModelSettings(signal?: AbortSignal): Promise<ModelSettings> { return api("/api/me/model-settings", { signal }); }
export function saveModelSettings(slot: ModelSlot, draft: ModelDraft, signal?: AbortSignal): Promise<unknown> { return api(`/api/me/model-settings/${slot}`, { method: "PUT", body: draft, signal }); }
export function deleteModelSettings(slot: ModelSlot, signal?: AbortSignal): Promise<unknown> { return api(`/api/me/model-settings/${slot}`, { method: "DELETE", signal }); }
function classifiedFailure(error: unknown): ModelTestResult | null {
  if (!(error instanceof ApiError) || error.status !== 502) return null;
  try {
    const detail = JSON.parse(error.message).detail;
    const kind = ["billing", "credential", "transient", "invalid"].includes(detail?.kind) ? detail.kind : "invalid";
    const code = /^(?:[1-5][0-9]{2}|[A-Za-z][A-Za-z0-9._]{0,63})$/.test(String(detail?.code ?? "")) ? detail.code : undefined;
    return { ok: false, kind, ...(code === undefined ? {} : { code }) };
  } catch { return { ok: false, kind: "invalid" }; }
}
export function modelRequestFailure(error: unknown): ModelTestResult | null { return classifiedFailure(error); }
export async function testModelSettings(slot: ModelSlot, draft: ModelDraft, signal?: AbortSignal): Promise<ModelTestResult> {
  try { return await api(`/api/me/model-settings/${slot}/test`, { method: "POST", body: draft, signal }); }
  catch (error) {
    const failure = classifiedFailure(error);
    if (failure) return failure;
    throw error;
  }
}
export function listModelSettings(slot: ModelSlot, draft: ModelDraft, signal?: AbortSignal): Promise<ModelListResult> {
  return api(`/api/me/model-settings/${slot}/models`, { method: "POST", body: draft, signal });
}
