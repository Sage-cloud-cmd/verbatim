import { api } from "../api/client.ts";
import type { AskResult } from "../api/detail.ts";
/** A1 保留 JSON 契约，只增加可取消请求与明确的降级原因；SSE 留给 A2。 */
export function askWithSignal(taskId: string, question: string, threadId: string | null, headers: Record<string, string>, signal: AbortSignal) {
  return api<AskResult & { fallback_reason?: string }>(`/api/tasks/${encodeURIComponent(taskId)}/questions`, {
    method: "POST", body: { question, ...(threadId ? { thread_id: threadId } : {}) }, headers, signal,
  });
}
export function waitingMessage(seconds: number): string {
  if (seconds < 4) return "正在读取转录、查找相关内容";
  if (seconds < 10) return "正在等待 AI 整理回答与证据";
  return "AI 仍在处理，可取消等待后重试";
}
