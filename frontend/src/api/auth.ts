/**
 * 账号相关的四条端点。登录页是**唯一**的调用方。
 *
 * 三条纪律：
 *   1. 全部走 `silent401`。登录页自己就是登录页——`api()` 默认在 401 时
 *      跳 `loginUrl()`，在这里等于「密码打错一次就把自己刷新掉」，
 *      服务端那句「邮箱或密码不正确，或账号尚未获准使用」永远看不见。
 *   2. 口令只作为请求体发出去，不落任何日志、不进 URL、不写存储。
 *      本文件里没有、也不许出现 `console.`。
 *   3. 错误一律由 `api()` 抛成 `ApiError`，`message` 就是后端 detail，
 *      直接展示给用户；这里不翻译、不改写、不吞。
 */
import { api } from "./client";
import type { CurrentUser } from "./session";

export interface LoginResult {
  ok: boolean;
  user: CurrentUser;
}

export function login(email: string, password: string): Promise<LoginResult> {
  return api<LoginResult>("/api/login", {
    method: "POST",
    body: { email, password },
    silent401: true,
  });
}

/**
 * 注册。两种结局由**响应体**区分，不是状态码：
 *   带邀请码且邀请有效 → `{ok, detail, redirect, user}` + 会话 cookie（可直接进工作台）
 *   其余               → `{ok, detail:"注册申请已提交，请等待管理员审核"}`（没有 cookie）
 * 服务端给的 `redirect` 是老工作台 `/`，新壳自己决定去 `/next`，所以这里
 * 只把它当作「已经开通」的信号，不当作地址用。
 */
export interface RegisterResult {
  ok: boolean;
  detail?: string | undefined;
  redirect?: string | undefined;
  user?: CurrentUser | undefined;
}

export function register(
  email: string,
  password: string,
  invite?: string | undefined,
): Promise<RegisterResult> {
  const code = (invite ?? "").trim();
  return api<RegisterResult>("/api/register", {
    method: "POST",
    body: code ? { email, password, invite: code } : { email, password },
    silent401: true,
  });
}

export interface InvitePreviewResult {
  valid: boolean;
  label?: string | undefined;
}

/**
 * 邀请码预览。只是**提示**，不是准入判定：这条端点限流 10 次 / 300 秒，
 * 失败（限流、离线）时调用方必须什么都不说，让提交时的服务端裁决。
 */
export function previewInvite(
  code: string,
  signal?: AbortSignal | undefined,
): Promise<InvitePreviewResult> {
  return api<InvitePreviewResult>(`/api/invite/${encodeURIComponent(code)}`, {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  return api<void>("/api/change-password", {
    method: "POST",
    body: { current_password: currentPassword, new_password: newPassword },
    silent401: true,
  });
}
