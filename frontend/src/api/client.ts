/**
 * 全站唯一的 HTTP 出入口。
 *
 * 审计结论：老代码在 app.js / detail.js / login.js / admin.js 里各写了一份
 * 逻辑相同的 `api()`，四份互相漂移（有的会跳登录页、有的静默、错误取值方式不同）。
 * 这里只留一份，并把三件事钉死：
 *   1. 非 2xx 一律抛 `ApiError`，`message` 就是后端的 `detail`（可直接展示给用户）
 *   2. 401 默认跳登录页并带 `next`；轮询这类后台请求传 `silent401` 只抛错不跳转
 *   3. 204 返回 undefined，不去解析空 body
 */

export class ApiError extends Error {
  readonly status: number;
  /**
   * 服务端 `Retry-After` 折算成的毫秒数；没有这个头时为 null。
   *
   * 429 的界面要么照着这个值倒数，要么就只能自己编一个：编短了用户点下去
   * 又是一个 429，编长了白等。限流器算得出准确的解封时刻（见
   * services/abuse.py），这里只负责把它原样带到调用方手上。
   */
  readonly retryAfterMs: number | null;

  constructor(status: number, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** `Retry-After` 只认「多少秒」这一种写法（HTTP 日期形式本站不发）。 */
export function retryAfterMs(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1000);
}

export interface RequestOptions {
  /** PUT 只有一处用途：站长后台的共享 AI 配置（PUT /api/admin/shared-ai）。 */
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | undefined;
  body?: unknown;
  /** 401 时不跳转登录页，只抛错。轮询、探测类请求必须开。 */
  silent401?: boolean | undefined;
  signal?: AbortSignal | undefined;
  /**
   * 额外请求头。目前唯一的用途是转发用户自带的 AI 配置（`X-AI-*`，见 api/ai.ts）。
   * 值可能含密钥，所以这里既不打日志也不进 URL——只作为请求头发出去。
   */
  headers?: Record<string, string> | undefined;
}

/**
 * 登录页地址，带上当前路径以便登录后回来。
 *
 * `/login` 现在就是这套新壳的登录页（服务端中间件里那条匿名重定向指向的也是
 * 它），所以 401 之后前后端落到同一个地址，不会再闪一次别的视觉语言。
 */
export function loginUrl(): string {
  const next = encodeURIComponent(window.location.pathname + window.location.search);
  return `/login?next=${next}`;
}

function gotoLogin(): void {
  window.location.assign(loginUrl());
}

async function readDetail(response: Response, fallback?: string): Promise<string> {
  const generic = fallback ?? `请求失败（${response.status}）`;
  try {
    const text = await response.text();
    if (!text) return generic;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && "detail" in parsed) {
        const detail = (parsed as { detail: unknown }).detail;
        if (typeof detail === "string" && detail) return detail;
      }
    } catch {
      /* 不是 JSON 就用原文，至少比「请求失败」有信息 */
    }
    return text.slice(0, 300);
  } catch {
    return generic;
  }
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, silent401 = false, signal, headers } = options;
  const init: RequestInit = { method, credentials: "same-origin" };
  if (signal) init.signal = signal;
  const merged: Record<string, string> = { ...headers };
  if (body !== undefined) {
    merged["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  if (Object.keys(merged).length > 0) init.headers = merged;

  const response = await fetch(path, init);
  if (response.status === 401) {
    // 401 的 detail 也要读出来。登录页就是靠它显示「邮箱或密码不正确，或账号
    // 尚未获准使用」——固定写死「需要登录」会把后端唯一一句可操作的提示丢掉。
    // 没有 body 时才回落到「需要登录」（轮询类请求走的正是这一支）。
    const detail = await readDetail(response, "需要登录");
    if (!silent401) gotoLogin();
    throw new ApiError(401, detail);
  }
  if (!response.ok) {
    throw new ApiError(response.status, await readDetail(response), retryAfterMs(response));
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

/**
 * 下载类请求。
 *
 * 审计缺陷 B7：老代码用 `<a download>` 点一下就立刻报「导出成功」，
 * 服务端返回 401/500 时用户看到的仍然是绿色成功提示。这里改成先真的把
 * 响应取回来、确认状态码，再用 blob 触发保存——失败会抛错，不会假成功。
 */
export async function download(path: string, fallbackName: string): Promise<void> {
  const response = await fetch(path, { credentials: "same-origin" });
  if (response.status === 401) {
    gotoLogin();
    throw new ApiError(401, "需要登录");
  }
  if (!response.ok) throw new ApiError(response.status, await readDetail(response));

  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const name = match?.[1] ? decodeURIComponent(match[1]) : fallbackName;

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // 立刻 revoke 会让部分浏览器拿不到内容，留一帧的余量。
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
