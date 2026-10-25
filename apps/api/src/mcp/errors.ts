import type { ApiErrorCode } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";

/**
 * Fixed wording per code. The DomainError's own message is never shown: it is written for logs
 * and may name internals, while a model only needs to know what went wrong and what to do next.
 */
const domainErrorText: Record<ApiErrorCode, string> = {
  validation_failed: "参数不合法，请检查后再试。",
  unauthorized: "MCP 令牌无效或已被吊销。",
  forbidden: "没有权限做这件事。",
  not_found:
    "找不到这个视频：video_id 不存在或不属于当前用户。可以用 list_videos 或 search_videos 查到正确的 video_id。",
  conflict: "视频当前的状态不允许这个操作，稍后再试。",
  limit_reached: "已经达到使用上限（例如同时进行的转录任务太多），请稍后再试。",
  payload_too_large: "内容超过大小上限。",
  unsupported_source:
    "服务器抓不到这个链接：它能直接抓的是 B 站视频、抖音作品、学丞的课程视频和公开的音视频文件链接。B 站、抖音、YouTube、小鹅通和学丞的页面，在电脑上可以用 Verbatim 浏览器扩展交过来；其他网站的视频，请用户下载下来或连声音录屏，再用 create_upload_link 给他一个上传链接。",
  internal: "Verbatim 服务器内部出错，请稍后再试。",
};

export class ToolFailure extends Error {
  constructor(readonly text: string) {
    super(text);
    this.name = "ToolFailure";
  }
}

/** What a tool error result says. Unknown errors are reported without any of their details. */
export function toolErrorText(error: unknown): string {
  if (error instanceof ToolFailure) return error.text;
  if (error instanceof DomainError) return domainErrorText[error.code] ?? domainErrorText.internal;
  return domainErrorText.internal;
}
