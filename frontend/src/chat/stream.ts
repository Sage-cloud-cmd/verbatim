import { ApiError } from "../api/client.ts";
import type { AskResult } from "../api/detail.ts";
export type QuestionResult = AskResult & { fallback_reason?: string };

/** Decode SSE frames across arbitrary UTF-8/network boundaries. No partial turn is committed. */
export async function readQuestionStream(response: Response, onText: (text: string) => void): Promise<QuestionResult> {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) return response.json();
  if (!response.body) throw new ApiError(502, "回答连接已中断，请重试");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        const lines = frame.split(/\r?\n/);
        const event = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
        const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        const payload = JSON.parse(data);
        if (event === "delta" && typeof payload.text === "string") onText(payload.text);
        if (event === "done") return payload as QuestionResult;
        if (event === "error") throw new ApiError(Number(payload.status) || 500, payload.detail || "回答没有完成，请重试");
      }
      if (done) throw new ApiError(502, "回答连接已中断，本次未完成；请重试");
      if (buffer.length > 1_000_000) throw new ApiError(502, "回答格式异常，请重试");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
