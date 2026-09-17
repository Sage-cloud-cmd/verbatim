import { api, ApiError } from "./client.ts";
export type ModelSlot = "asr_primary" | "asr_backup" | "ai";
export interface ModelMeta { provider: string; base_url: string; model: string; key_hint: string; usable: boolean }
export interface ModelDraft { provider: string; base_url: string; model: string; key: string }
export interface ModelSettings { asr_primary: ModelMeta | null; asr_backup: ModelMeta | null; ai: ModelMeta | null; shared_ai_available: boolean }
export interface ModelTestResult { ok: boolean; kind?: string; code?: string | number; message?: string }
export function fetchModelSettings(signal?: AbortSignal): Promise<ModelSettings> { return api("/api/me/model-settings", { signal }); }
export function saveModelSettings(slot: ModelSlot, draft: ModelDraft): Promise<unknown> { return api(`/api/me/model-settings/${slot}`, { method: "PUT", body: draft }); }
export function deleteModelSettings(slot: ModelSlot): Promise<unknown> { return api(`/api/me/model-settings/${slot}`, { method: "DELETE" }); }
export async function testModelSettings(slot: ModelSlot, draft: ModelDraft): Promise<ModelTestResult> {
  try { return await api(`/api/me/model-settings/${slot}/test`, { method: "POST", body: draft }); }
  catch (error) {
    if (error instanceof ApiError && error.status === 502) {
      try {
        const detail = JSON.parse(error.message).detail;
        const kind = ["billing", "credential", "transient", "invalid"].includes(detail?.kind) ? detail.kind : "invalid";
        const code = /^(?:[1-5][0-9]{2}|[A-Za-z][A-Za-z0-9._]{0,63})$/.test(String(detail?.code ?? "")) ? detail.code : undefined;
        return { ok: false, kind, ...(code === undefined ? {} : { code }) };
      } catch { return { ok: false, kind: "invalid" }; }
    }
    throw error;
  }
}
