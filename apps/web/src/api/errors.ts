import type { JobErrorCode, ProviderTestFailure } from "@verbatim/contract";
import { ApiError, type ErrorCode } from "./client";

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
 * A Chinese sentence for any error: the server's own words for `serverWorded` codes, otherwise
 * `overrides` (context-specific wording per code), otherwise a default.
 */
export function describeError(
  error: unknown,
  overrides: Partial<Record<ErrorCode, string>> = {},
): string {
  if (error instanceof ApiError) {
    if (error.fromServer && serverWorded.has(error.code)) return error.message;
    return overrides[error.code] ?? defaults[error.code];
  }
  if (error instanceof DOMException && error.name === "AbortError") return "已取消";
  return defaults.internal;
}

export const isApiError = (error: unknown, code: ErrorCode): error is ApiError =>
  error instanceof ApiError && error.code === code;

const jobErrors: Record<JobErrorCode, string> = {
  source_unavailable: "来源无法访问，可能已删除或设为私密",
  source_unsupported: "不支持这个来源",
  media_too_long: "视频超过了时长上限",
  media_too_large: "文件超过了大小上限",
  download_failed: "下载音频失败",
  asr_not_configured: "还没有配置语音识别",
  asr_auth_failed: "语音识别的 Key 无效或已过期",
  asr_quota_exceeded: "语音识别的额度用完了",
  asr_failed: "语音识别失败",
  llm_not_configured: "还没有配置 LLM",
  llm_auth_failed: "LLM 的 Key 无效或已过期",
  llm_quota_exceeded: "LLM 的额度用完了",
  llm_failed: "LLM 调用失败",
  timed_out: "处理超时",
  canceled: "已取消",
  internal: "服务器内部错误",
};

export const describeJobError = (code: JobErrorCode) => jobErrors[code];

/** Job failures the person fixes in settings rather than by retrying as-is. */
const settingsProblems = new Set<JobErrorCode>([
  "asr_not_configured",
  "asr_auth_failed",
  "asr_quota_exceeded",
  "llm_not_configured",
  "llm_auth_failed",
  "llm_quota_exceeded",
]);
export const isSettingsProblem = (code: JobErrorCode) => settingsProblems.has(code);

const testFailures: Record<ProviderTestFailure, string> = {
  auth_failed: "Key 无效或没有权限",
  quota_exceeded: "额度不足",
  not_found: "接口地址或模型不存在",
  timeout: "20 秒内没有响应",
  unreachable: "连不上接口地址",
  invalid_response: "服务商返回了无法识别的内容",
};

export const describeTestFailure = (reason: ProviderTestFailure) => testFailures[reason];
