import {
  ApiError,
  type ApiErrorCode,
  CreateVideoResponse,
  type ImportRequest,
  LookupResponse,
  Notes,
  routes,
  TranscriptPage,
  VideoDetail,
  VideoSummary,
} from "@verbatim/contract";
import type { Settings } from "./settings";

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; code?: ApiErrorCode | undefined };

type Schema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } };

export type ApiDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  readSettings: () => Promise<Settings>;
};

export const SETTINGS_CHANGED = "扩展连接的账号或服务器刚刚变了，这次结果已作废，请再试一次。";

const errorText: Record<ApiErrorCode, string> = {
  validation_failed: "Verbatim 不接受这次提交的内容。",
  unauthorized: "令牌无效或已被吊销：请在 Verbatim 设置页重新连接扩展。",
  forbidden: "这个令牌没有权限做这件事。",
  not_found: "Verbatim 里找不到这个视频。",
  conflict: "视频当前的状态不允许这个操作，稍后再试。",
  limit_reached: "同时进行的转录任务太多了，等一会儿再试。",
  payload_too_large: "内容太大，Verbatim 不接受。",
  unsupported_source: "Verbatim 不支持这个页面。",
  unavailable: "Verbatim 依赖的服务暂时连不上，请稍后再试。",
  internal: "Verbatim 服务器出错了，请稍后再试。",
};

function failure(
  status: number,
  body: unknown,
): { ok: false; message: string; code?: ApiErrorCode } {
  const parsed = ApiError.safeParse(body);
  if (parsed.success) {
    const { code, message } = parsed.data.error;
    // A refused action comes with the server's own reason ("转录还没有完成", "请先在设置里配置 LLM").
    const reason = code === "conflict" && message.trim() ? message.trim().slice(0, 200) : null;
    return { ok: false, message: reason ?? errorText[code], code };
  }
  if (status === 401) return { ok: false, message: errorText.unauthorized, code: "unauthorized" };
  return { ok: false, message: `Verbatim 返回了错误（HTTP ${status}）。` };
}

function path(template: string, params: Record<string, string> = {}): string {
  return template.replace(/:([a-zA-Z]+)/g, (_, key: string) =>
    encodeURIComponent(params[key] ?? ""),
  );
}

/**
 * The extension's calls to the Verbatim API, made only from the background worker with the
 * extension token. If the server or token changes while a request is in flight, the response is
 * thrown away: it belongs to the account that was just replaced.
 */
export function createApi(deps: ApiDeps) {
  async function call<T>(
    method: string,
    target: string,
    schema: Schema<T>,
    body?: unknown,
  ): Promise<Result<T>> {
    const settings = await deps.readSettings();
    if (!settings.token) {
      return { ok: false, message: "扩展还没连接 Verbatim：请在 Verbatim 设置页点「连接扩展」。" };
    }
    let response: Response;
    let payload: unknown = null;
    try {
      response = await deps.fetch(`${settings.serverOrigin}${target}`, {
        method,
        headers: {
          Authorization: `Bearer ${settings.token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? null : JSON.stringify(body),
        credentials: "omit",
      });
      payload = await response.json().catch(() => null);
    } catch {
      return { ok: false, message: `连不上 Verbatim 服务器（${settings.serverOrigin}）。` };
    }
    const now = await deps.readSettings();
    if (now.serverOrigin !== settings.serverOrigin || now.token !== settings.token) {
      return { ok: false, message: SETTINGS_CHANGED };
    }
    if (!response.ok) return failure(response.status, payload);
    const parsed = schema.safeParse(payload);
    if (!parsed.success)
      return { ok: false, message: "Verbatim 返回的内容和扩展对不上，可能需要更新扩展。" };
    return { ok: true, value: parsed.data };
  }

  return {
    lookup: (pageUrl: string) =>
      call(
        "GET",
        `${routes.lookupImport.path}?${new URLSearchParams({ pageUrl })}`,
        LookupResponse,
      ),
    createImport: (request: ImportRequest) =>
      call("POST", routes.createImport.path, CreateVideoResponse, request),
    getVideo: (id: string) => call("GET", path(routes.getVideo.path, { id }), VideoDetail),
    getTranscript: (id: string, cursor?: string) => {
      const query = new URLSearchParams({ limit: "1000", ...(cursor ? { cursor } : {}) });
      return call("GET", `${path(routes.getTranscript.path, { id })}?${query}`, TranscriptPage);
    },
    getNotes: (id: string) => call("GET", path(routes.getNotes.path, { id }), Notes),
    /** Transcribe again: after a failure, or over a finished transcript. */
    retryVideo: (id: string) => call("POST", path(routes.retryVideo.path, { id }), VideoSummary),
    /** Write the notes (again): when there are none, they failed, or the transcript changed. */
    regenerateNotes: (id: string) =>
      call("POST", path(routes.regenerateNotes.path, { id }), VideoSummary),
  };
}

export type Api = ReturnType<typeof createApi>;
