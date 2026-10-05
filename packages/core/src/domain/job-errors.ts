import type { JobErrorCode } from "@verbatim/contract";

// Why a transcript or notes job failed, in the words the web page and the extension both show.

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
  sponsor_quota_exceeded: "这个月的免费转录额度用完了，下个月恢复；也可以在设置里填自己的 Key",
  llm_not_configured: "还没有配置 LLM",
  llm_auth_failed: "LLM 的 Key 无效或已过期",
  llm_quota_exceeded: "LLM 的额度用完了",
  llm_failed: "LLM 调用失败",
  timed_out: "处理超时",
  canceled: "已取消",
  internal: "服务器内部错误",
};

export const describeJobError = (code: JobErrorCode): string => jobErrors[code];

/** Job failures the person fixes in settings rather than by retrying as-is. */
const settingsProblems = new Set<JobErrorCode>([
  "asr_not_configured",
  "asr_auth_failed",
  "asr_quota_exceeded",
  "sponsor_quota_exceeded",
  "llm_not_configured",
  "llm_auth_failed",
  "llm_quota_exceeded",
]);

export const isSettingsProblem = (code: JobErrorCode): boolean => settingsProblems.has(code);
