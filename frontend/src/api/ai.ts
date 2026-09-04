/**
 * 用户自带 AI 配置（BYOK）的请求头通路。
 *
 * 老页面靠外部脚本 `static/ai-settings.js` 暴露的 `window.VTAI.headers()` 拿这三个头。
 * /next 不加载那个脚本，所以这里把**同一份存储契约**复刻出来：
 *   - 存储键 `vt_ai_config:{userId}`，按登录账号隔离（切账号不会串用别人的 key）
 *   - 值是 `{key, base_url?, model?}` 的 JSON
 *   - 站长（admin）不发个人头，服务端走全站共享配置
 * 键名与形状必须与老页面**逐字一致**，否则用户在旧页面填的 key 在新页面失效。
 *
 * 安全约束（不要放宽）：
 *   - key 只作为请求头发出，绝不进 URL、日志、toast 或错误信息
 *   - 本模块不提供「读出明文 key」的导出，只给能直接交给 fetch 的头对象
 *   - 迁移 / 清理旧的全局键 `vt_ai_config` 由老页面负责，这里不碰：
 *     新页面误删会让还在用旧页面的用户丢配置
 */
import type { CurrentUser } from "./session";

const PERSONAL_KEY_PREFIX = "vt_ai_config:";

interface StoredAIConfig {
  key?: unknown;
  base_url?: unknown;
  model?: unknown;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 当前账号的 AI 请求头。没配（或还不知道是谁）就返回空对象——
 * 服务端会退回站长共享配置，不是错误。
 */
export function aiHeaders(user: CurrentUser | undefined): Record<string, string> {
  if (!user?.id || user.role === "admin") return {};
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(`${PERSONAL_KEY_PREFIX}${user.id}`);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: StoredAIConfig | null = null;
  try {
    parsed = JSON.parse(raw) as StoredAIConfig;
  } catch {
    return {};
  }
  const key = text(parsed?.key);
  if (!key) return {};
  const headers: Record<string, string> = { "X-AI-Key": key };
  const baseUrl = text(parsed?.base_url);
  const model = text(parsed?.model);
  if (baseUrl) headers["X-AI-Base-URL"] = baseUrl;
  if (model) headers["X-AI-Model"] = model;
  return headers;
}

/** 这个账号有没有自己的 AI 配置。用于界面提示，不返回也不泄露 key 本身。 */
export function hasPersonalAIConfig(user: CurrentUser | undefined): boolean {
  return Object.keys(aiHeaders(user)).length > 0;
}
