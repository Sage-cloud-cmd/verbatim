/** Legacy browser settings are read only for an explicit server migration. New requests use the server configuration. */
import type { CurrentUser } from "./session";
import { fetchModelSettings, saveModelSettings } from "./modelSettings.ts";

function storageKey(user: CurrentUser | undefined): string { return user?.id ? `vt_ai_config:${user.id}` : ""; }
function readStored(user: CurrentUser | undefined): { key: string; base_url: string; model: string } | null {
  const scoped = storageKey(user);
  if (!scoped) return null;
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(scoped) ?? "null");
    if (!value || typeof value !== "object" || !("key" in value) || typeof value.key !== "string" || !value.key.trim()) return null;
    return { key: value.key.trim(), base_url: "base_url" in value && typeof value.base_url === "string" ? value.base_url : "", model: "model" in value && typeof value.model === "string" ? value.model : "" };
  } catch { return null; }
}
export function aiHeaders(_user: CurrentUser | undefined): Record<string, string> { return {}; }
export function hasLegacyAIConfig(user: CurrentUser | undefined): boolean { return readStored(user) !== null; }
export async function syncLegacyAIConfig(user: CurrentUser | undefined, signal?: AbortSignal): Promise<void> {
  const saved = await fetchModelSettings(signal);
  if (saved.ai) throw new Error("服务器上已有 AI 配置，请勿覆盖。");
  const legacy = readStored(user);
  if (!legacy) throw new Error("本浏览器没有可同步的配置。");
  // 旧版允许地址、模型留空，由服务端补默认值；新接口要求显式填写，同步时补上同样的默认值。
  await saveModelSettings("ai", {
    provider: "openai_compatible",
    key: legacy.key,
    base_url: legacy.base_url.trim() || "https://api.openai.com/v1",
    model: legacy.model.trim() || "gpt-4o-mini",
  }, signal);
  window.localStorage.removeItem(storageKey(user));
}
