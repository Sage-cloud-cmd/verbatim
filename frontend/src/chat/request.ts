import { api, ApiError, loginUrl } from "../api/client.ts";
import { readQuestionStream } from "./stream.ts";
import type { AskResult } from "../api/detail.ts";
/** Accept 协商 SSE；旧 JSON 响应在同一次请求内回退，不重发 POST。 */
export async function askWithSignal(taskId: string, question: string, threadId: string | null, headers: Record<string, string>, signal: AbortSignal, onText?: (text: string) => void) {
  if (onText) {
    const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/questions`, {
      method: "POST", credentials: "same-origin", signal,
      headers: { ...headers, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ question, ...(threadId ? { thread_id: threadId } : {}) }),
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      if (response.status === 401) window.location.assign(loginUrl());
      throw new ApiError(response.status, detail.detail || "问答请求失败，请重试");
    }
    return readQuestionStream(response, onText);
  }
  return api<AskResult & { fallback_reason?: string }>(`/api/tasks/${encodeURIComponent(taskId)}/questions`, {
    method: "POST", body: { question, ...(threadId ? { thread_id: threadId } : {}) }, headers, signal,
  });
}
export function waitingMessage(seconds: number): string {
  if (seconds < 4) return "正在读取转录、查找相关内容";
  if (seconds < 10) return "正在等待 AI 整理回答与证据";
  return "AI 仍在处理，可取消等待后重试";
}
