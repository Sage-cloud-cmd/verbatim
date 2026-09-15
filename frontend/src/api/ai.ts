/**
 * 用户自带 AI 配置（BYOK）的请求头通路。
 *
 * 老页面靠外部脚本 `static/ai-settings.js`（已删除）暴露的 `window.VTAI.headers()` 拿这三个头。
 * 新版页面不加载那个脚本，所以这里把**同一份存储契约**复刻出来：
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
 *
 * 写侧（新版的「AI 设置」弹窗）在这里，理由和读侧一样：**明文只在本模块里存在**。
 * 老弹窗把已存的 key 直接填回输入框（`$('#vtai-key').value = c.key`），于是一把
 * 长期有效的密钥每次打开设置都会重新出现在 DOM 里 —— 截图、录屏、共享屏幕、
 * 浏览器扩展读 value，任何一条都能把它带走。新弹窗改成**只写不回显**：
 *   · 输入框里的值只可能是用户这一次现敲的；
 *   · 「留空 = 不改」由 `savePersonalAIConfig` 在模块内部合并已存的 key 完成；
 *   · 「测试连接」需要已存 key 时走 `draftAIHeaders`，它返回的是一个直接交给
 *     fetch 的头对象，调用方从头到尾不读它。
 */
import { api } from "./client";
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

/** 账号隔离的存储键。admin 没有个人配置，返回空串表示「没有可读写的位置」。 */
function storageKey(user: CurrentUser | undefined): string {
  if (!user?.id || user.role === "admin") return "";
  return `${PERSONAL_KEY_PREFIX}${user.id}`;
}

/** 读出已存的整份配置。**模块私有**：它带着明文 key，不导出。 */
function readStored(user: CurrentUser | undefined): StoredAIConfig | null {
  const scoped = storageKey(user);
  if (!scoped) return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(scoped);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredAIConfig;
  } catch {
    return null;
  }
}

function headersFrom(key: string, baseUrl: string, model: string): Record<string, string> {
  if (!key) return {};
  const headers: Record<string, string> = { "X-AI-Key": key };
  if (baseUrl) headers["X-AI-Base-URL"] = baseUrl;
  if (model) headers["X-AI-Model"] = model;
  return headers;
}

/**
 * 当前账号的 AI 请求头。没配（或还不知道是谁）就返回空对象——
 * 服务端会退回站长共享配置，不是错误。
 */
export function aiHeaders(user: CurrentUser | undefined): Record<string, string> {
  const parsed = readStored(user);
  return headersFrom(text(parsed?.key), text(parsed?.base_url), text(parsed?.model));
}

/** 这个账号有没有自己的 AI 配置。用于界面提示，不返回也不泄露 key 本身。 */
export function hasPersonalAIConfig(user: CurrentUser | undefined): boolean {
  return Object.keys(aiHeaders(user)).length > 0;
}

/**
 * 弹窗要预填的那部分配置。**刻意不含 key**：接口地址与模型名不是秘密，
 * 密钥是；把三者放在同一个返回值里，早晚会有人顺手把 key 也填回输入框。
 */
export interface PersonalAIMeta {
  base_url: string;
  model: string;
  /** 有没有已保存的密钥。只回布尔值，与服务端共享 AI 的 `has_key` 同一种做法。 */
  has_key: boolean;
}

export function readPersonalAIMeta(user: CurrentUser | undefined): PersonalAIMeta {
  const parsed = readStored(user);
  return {
    base_url: text(parsed?.base_url),
    model: text(parsed?.model),
    has_key: Boolean(text(parsed?.key)),
  };
}

export interface PersonalAIDraft {
  /** 用户这一次现敲的密钥。留空 = 沿用已存的那把（由本模块内部合并）。 */
  key: string;
  base_url: string;
  model: string;
}

/**
 * 保存个人配置。存储形状与老页面**逐字节一致**：`{key, base_url, model}`。
 *
 * 留空的 key 会在这里与已存的那把合并 —— 调用方既拿不到旧 key，也不需要拿到。
 * 一把都没有时抛错：写一份没有 key 的配置进去，`aiHeaders` 会当成「没配置」，
 * 而用户以为自己保存成功了。
 */
export function savePersonalAIConfig(user: CurrentUser | undefined, draft: PersonalAIDraft): void {
  const scoped = storageKey(user);
  if (!scoped) throw new Error("账号信息尚未加载，请稍后重试");
  const key = text(draft.key) || text(readStored(user)?.key);
  if (!key) throw new Error("Key 为空。如需删除已保存的配置请点「清除」");
  const payload = {
    key,
    base_url: text(draft.base_url),
    model: text(draft.model),
  };
  try {
    window.localStorage.setItem(scoped, JSON.stringify(payload));
  } catch {
    throw new Error("浏览器存储不可用，配置没有保存");
  }
}

/** 删除这个账号的个人配置。老的全局键 `vt_ai_config` 仍然不碰，见文件抬头。 */
export function clearPersonalAIConfig(user: CurrentUser | undefined): void {
  const scoped = storageKey(user);
  if (!scoped) return;
  try {
    window.localStorage.removeItem(scoped);
  } catch {
    /* 存储不可用时本来也没有东西可删 */
  }
}

/**
 * 「测试连接」要用的头。
 *
 * 表单里现敲的 key 优先；留空则回落到已存的那把（**在本模块内部读取**，
 * 不经过调用方）。两者都没有时返回空对象，服务端会去测站长共享 AI，
 * 并在响应里用 `shared: true` 如实说明测的是谁 —— 这正是我们要让用户看到的。
 */
export function draftAIHeaders(
  user: CurrentUser | undefined,
  draft: PersonalAIDraft,
): Record<string, string> {
  const key = text(draft.key) || text(readStored(user)?.key);
  return headersFrom(key, text(draft.base_url), text(draft.model));
}

export interface AITestResult {
  ok: boolean;
  /** 服务端实际连上的模型名。 */
  model: string;
  latency_ms: number;
  /** true = 这次测的是站长共享 AI，不是个人配置。 */
  shared: boolean;
  /**
   * 长文流式自检：这份配置能不能一口气写完一份 AI 笔记那么长的内容。
   * 「连得上」不等于「能用」——中转站最常见的坏法是短请求正常、长输出中途断。
   * 旧版服务端不返回这三项，界面据 undefined 判断「没测过」。
   */
  stream_ok?: boolean;
  stream_chars?: number;
  stream_detail?: string;
}

/**
 * 连通性自检。400（地址非法 / 没有可用配置）与 502（上游失败）的 `detail`
 * 由 api/client.ts 原样带出来，调用方**照抄**给用户，不要再翻译一遍。
 */
export function testAIConnection(headers: Record<string, string>): Promise<AITestResult> {
  return api<AITestResult>("/api/ai/test", { method: "POST", headers });
}
