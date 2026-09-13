/**
 * 导入令牌（`/api/import-token`）。
 *
 * 这枚令牌**等同密码**：拿着它可以以这个账号的身份创建任务（扩展和书签就是
 * 这么用的）。因此本模块只做三件事，一件不多：
 *   · POST 换一枚新令牌（旧的当场失效 —— 已配对的扩展与已拖到书签栏的旧书签
 *     都会一起失效，界面必须先说清楚再让用户点）；
 *   · DELETE 吊销（204，没有响应体）；
 *   · GET 只回 `configured` 布尔值，服务端**不会**把已发的令牌读回来。
 *
 * 令牌的去向只有两处：`postMessage` 给扩展、以及用户主动点开的那个揭示框。
 * 它不许进 toast、错误文案、console、URL 或任何浏览器存储。
 */
import { api } from "./client";

export interface ImportTokenResult {
  token: string;
}

/** 签发一枚新令牌。**会让之前的配对与书签立刻失效**。 */
export function issueImportToken(): Promise<ImportTokenResult> {
  return api<ImportTokenResult>("/api/import-token", { method: "POST" });
}

export function revokeImportToken(): Promise<void> {
  return api<void>("/api/import-token", { method: "DELETE" });
}

export interface ImportTokenStatus {
  configured: boolean;
}

/** 探测用，未登录时不该把人踢去登录页，所以 silent401。 */
export function fetchImportTokenStatus(signal?: AbortSignal): Promise<ImportTokenStatus> {
  return api<ImportTokenStatus>("/api/import-token", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}
