import type { ProviderTestFailure } from "@verbatim/contract";
import { ApiError, type ErrorCode, isRestartAnswer } from "./client";

export { isRestartAnswer };

/**
 * What a page says when the server is restarting (a release): a read or a write it does not do
 * twice was sent again for some seconds without luck; any other write was not sent again (it may
 * have been done). Nothing is wrong with the person's network.
 */
const RESTARTING = "服务器正在重启，过几秒再试一次";
/** The proxy gave up waiting on the server (504): it is reached, and slow, not the network. */
const SLOW = "服务器这次没有及时回应，请稍后再试";

/** Wording per error code, and for the server restarting (`restarting`), where a page has its own. */
export type Wording = Partial<Record<ErrorCode | "restarting", string>>;

const defaults: Record<ErrorCode, string> = {
  validation_failed: "提交的内容不符合要求",
  unauthorized: "登录已过期，请重新登录",
  forbidden: "没有权限执行这个操作",
  not_found: "找不到了，可能已被删除",
  conflict: "状态已经变了，请刷新后再试",
  limit_reached: "已达上限或操作太频繁，请稍后再试",
  payload_too_large: "文件太大，超过了上传上限",
  unsupported_source: "暂不支持这个来源",
  internal: "服务器出错了，请稍后再试",
  network: "连不上服务器，请检查网络后重试",
  invalid_response: "服务器返回的数据异常，请刷新页面重试",
};

/**
 * Codes whose server message already says exactly what went wrong ("转录还没有完成",
 * "至少要保留一个可用的管理员"); the page's guess per code would be less precise.
 */
const serverWorded = new Set<ErrorCode>([
  "conflict",
  "not_found",
  "forbidden",
  "limit_reached",
  "unsupported_source",
  "payload_too_large",
]);

/**
 * The server had nothing to say: a `DomainError` thrown without words carries its code as its
 * message, and showing a person the literal "conflict" helps no one.
 */
const sayingNothing = (error: ApiError): boolean => {
  const message = error.message.trim();
  return message === "" || message.toLowerCase() === error.code;
};

/**
 * A Chinese sentence for any error: the server's own words for `serverWorded` codes (when it
 * had some), otherwise `overrides` (context-specific wording per code), otherwise a default. The
 * server restarting is told as that, never as the person's network failing.
 */
export function describeError(error: unknown, overrides: Wording = {}): string {
  if (error instanceof ApiError) {
    if (error.fromServer && serverWorded.has(error.code) && !sayingNothing(error))
      return error.message;
    if (isRestartAnswer(error)) return overrides.restarting ?? RESTARTING;
    if (error.code === "network" && error.status === 504) return SLOW;
    return overrides[error.code] ?? defaults[error.code];
  }
  if (error instanceof DOMException && error.name === "AbortError") return "已取消";
  return defaults.internal;
}

export const isApiError = (error: unknown, code: ErrorCode): error is ApiError =>
  error instanceof ApiError && error.code === code;

/**
 * Whether a failed read is asked again straight away, after `failures` tries: only when the
 * server was not reached at all (an answer of 4xx or 5xx will not change by asking again), twice
 * at most, and not after waiting out the time limit: by then the page says it cannot reach the
 * server and keeps trying from there.
 */
export const retryRead = (failures: number, error: unknown): boolean =>
  isApiError(error, "network") && !error.timedOut && failures < 2;

// Job failures are worded in core, so the extension says the same thing.
export { describeJobError, isSettingsProblem } from "@verbatim/core";

const testFailures: Record<ProviderTestFailure, string> = {
  auth_failed: "Key 无效或没有权限",
  quota_exceeded: "额度不足",
  not_found: "接口地址或模型不存在",
  timeout: "20 秒内没有响应",
  unreachable: "连不上接口地址",
  invalid_response: "服务商返回了无法识别的内容",
};

/**
 * Why a test or a model list did not work. `vendor`: the listed vendor's name when one was chosen.
 * Its address is fixed and not on the form, so the words blame the model or name the vendor
 * instead of an 接口地址 the person never typed.
 */
export function describeTestFailure(reason: ProviderTestFailure, vendor?: string): string {
  if (vendor !== undefined && reason === "not_found") return "模型不存在";
  if (vendor !== undefined && reason === "unreachable")
    return `连不上${/^[A-Za-z]/.test(vendor) ? " " : ""}${vendor}`;
  return testFailures[reason];
}
