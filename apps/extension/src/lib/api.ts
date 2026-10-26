import {
  ApiError,
  type ApiErrorCode,
  BilibiliParts,
  BilibiliPartsImport,
  CreateVideoResponse,
  type ImportRequest,
  LookupResponse,
  Notes,
  routes,
  type Segment,
  TextSoFar,
  TranscriptPage,
  VideoDetail,
  VideoSummary,
} from "@verbatim/contract";
import type { Settings } from "./settings";

/**
 * A request that failed. `transient` when there is no answer to trust — the server took too long
 * (`slow`) or could not be reached (`unreachable`) — so the same request is worth making again.
 */
export type Failure = {
  ok: false;
  message: string;
  code?: ApiErrorCode | undefined;
  transient?: "slow" | "unreachable" | undefined;
};

export type Result<T> = { ok: true; value: T } | Failure;

type Schema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } };

export type ApiDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  readSettings: () => Promise<Settings>;
  /**
   * The server refused the token these settings hold (401), or answered a request made with them:
   * what pairing with the website goes by (`background/refusals.ts`).
   */
  tokenRefused?: (settings: Settings) => void;
  tokenAccepted?: (settings: Settings) => void;
  /** Timers for the request deadlines; the global ones unless a test brings its own. */
  setTimeout?: (run: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
};

export const SETTINGS_CHANGED = "扩展的连接刚变了，请再试一次。";

// How long each kind of request may take. The server is a slow link away (about half a second per
// round trip, sometimes several), and now and then a request simply never comes back: without a
// deadline that one request holds up everything queued behind it.
/** Lookups, a video's status, its notes. */
export const READ_TIMEOUT_MS = 8_000;
/** A whole transcript: one large answer. */
export const TRANSCRIPT_TIMEOUT_MS = 20_000;
/** 「重新转录」 and 「生成笔记」: small requests the server answers at once. */
export const ACTION_TIMEOUT_MS = 15_000;
/** Handing a page over, by what is sent. */
export const IMPORT_TIMEOUT_MS = {
  link: 30_000,
  /** Up to 20 000 caption lines going up. */
  subtitles: 90_000,
  /**
   * The server answers at once and downloads the audio afterwards. One from before that change
   * downloads inside the request and may take ten minutes over it; the panel does not wait for
   * this answer either way (it shows the video as soon as a lookup finds it).
   */
  media: 615_000,
} as const satisfies Record<ImportRequest["kind"], number>;

const SLOW = "连接慢，Verbatim 服务器还没有回应。";

const errorText: Record<ApiErrorCode, string> = {
  validation_failed: "Verbatim 不接受这次提交的内容。",
  unauthorized: "扩展的令牌失效了，请重新连接。",
  forbidden: "这个令牌没有权限做这件事。",
  not_found: "Verbatim 里找不到这个视频。",
  conflict: "视频当前的状态不允许这个操作，稍后再试。",
  limit_reached: "同时进行的转录任务太多了，等一会儿再试。",
  payload_too_large: "内容太大，Verbatim 不接受。",
  unsupported_source: "Verbatim 不支持这个页面。",
  internal: "Verbatim 服务器出错了，请稍后再试。",
};

/**
 * The server's own reason for refusing, when it gives one ("音频地址已失效，请刷新视频页面后再试",
 * "同时最多转 3 个视频，请等前面的转完"): it knows what the extension cannot. Not for `internal`,
 * whose text is not written for the person, nor for `unauthorized`, where the way out is in the
 * extension. A refusal without a reason carries its code as the message.
 */
function serverReason(code: ApiErrorCode, message: string): string | null {
  if (code === "internal" || code === "unauthorized") return null;
  const text = message.trim();
  return text === "" || text === code ? null : text.slice(0, 200);
}

function failure(status: number, body: unknown): Failure {
  const parsed = ApiError.safeParse(body);
  if (parsed.success) {
    const { code, message } = parsed.data.error;
    return { ok: false, message: serverReason(code, message) ?? errorText[code], code };
  }
  if (status === 401) return { ok: false, message: errorText.unauthorized, code: "unauthorized" };
  // A proxy in front of the server answering for it: the server itself may be fine in a moment.
  if (status === 502 || status === 503 || status === 504) {
    return {
      ok: false,
      message: `Verbatim 暂时没有回应（HTTP ${status}）。`,
      transient: "unreachable",
    };
  }
  return { ok: false, message: `Verbatim 返回了错误（HTTP ${status}）。` };
}

function path(template: string, params: Record<string, string> = {}): string {
  return template.replace(/:([a-zA-Z]+)/g, (_, key: string) =>
    encodeURIComponent(params[key] ?? ""),
  );
}

type CallOptions = {
  body?: unknown;
  timeoutMs: number;
  /** Aborts the request when whoever asked no longer wants the answer. */
  signal?: AbortSignal | undefined;
};

/** One page of a transcript holds at most this many segments (`TranscriptQuery.limit`). */
const TRANSCRIPT_PAGE = 10_000;
/** What a server from before the one-request transcript accepts. */
const TRANSCRIPT_PAGE_OLD = 1_000;
/** An import holds at most 20 000 segments. */
const MAX_TRANSCRIPT_SEGMENTS = 20_000;

/**
 * The extension's calls to the Verbatim API, made only from the background worker with the
 * extension token. Every request has a deadline. If the server or token changes while a request is
 * in flight, the response is thrown away: it belongs to the account that was just replaced.
 */
export function createApi(deps: ApiDeps) {
  const startTimer = deps.setTimeout ?? ((run, ms) => setTimeout(run, ms));
  const stopTimer =
    deps.clearTimeout ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let transcriptPage: number = TRANSCRIPT_PAGE;

  async function call<T>(
    method: string,
    target: string,
    schema: Schema<T>,
    { body, timeoutMs, signal }: CallOptions,
  ): Promise<Result<T>> {
    const settings = await deps.readSettings();
    if (!settings.token) {
      return {
        ok: false,
        message: "扩展还没连接 Verbatim。",
      };
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = startTimer(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const dropped = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener("abort", dropped, { once: true });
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
        signal: controller.signal,
      });
      // The deadline covers the body too: a large answer can stall halfway.
      const text = await response.text();
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    } catch {
      if (timedOut) return { ok: false, message: SLOW, transient: "slow" };
      if (signal?.aborted) return { ok: false, message: "这次请求已经不需要了。" };
      return {
        ok: false,
        message: `连不上 Verbatim 服务器（${settings.serverOrigin}）。`,
        transient: "unreachable",
      };
    } finally {
      stopTimer(timer);
      signal?.removeEventListener("abort", dropped);
    }
    const now = await deps.readSettings();
    if (now.serverOrigin !== settings.serverOrigin || now.token !== settings.token) {
      return { ok: false, message: SETTINGS_CHANGED };
    }
    if (!response.ok) {
      const refused = failure(response.status, payload);
      if (refused.code === "unauthorized") deps.tokenRefused?.(settings);
      return refused;
    }
    deps.tokenAccepted?.(settings);
    const parsed = schema.safeParse(payload);
    if (!parsed.success) return { ok: false, message: "扩展可能需要更新。" };
    return { ok: true, value: parsed.data };
  }

  function transcriptPageOf(
    id: string,
    query: { limit: number; cursor?: string | undefined; expectedRevision?: number | undefined },
    signal: AbortSignal | undefined,
  ) {
    const search = new URLSearchParams({ limit: String(query.limit) });
    if (query.cursor !== undefined) search.set("cursor", query.cursor);
    // An answer to a request that names its revision never changes: the browser may keep it.
    if (query.expectedRevision !== undefined) {
      search.set("expectedRevision", String(query.expectedRevision));
    }
    return call("GET", `${path(routes.getTranscript.path, { id })}?${search}`, TranscriptPage, {
      timeoutMs: TRANSCRIPT_TIMEOUT_MS,
      signal,
    });
  }

  /**
   * Everything a transcript has, in one request for all but the very longest. `revision` is the one
   * the caller knows of: an answer asked for by revision never changes, so the browser keeps it for
   * good and the next opening costs no round trip. When the transcript has moved on from that
   * revision the answer is `conflict` — the video's record says which it is now. With `revision`
   * null, whatever is there is read, and the answer says which revision that was.
   */
  async function readTranscript(
    id: string,
    revision: number | null,
    signal?: AbortSignal,
  ): Promise<Result<{ segments: Segment[]; revision: number | null }>> {
    let expected = revision;
    const segments: Segment[] = [];
    let cursor: string | undefined;
    while (segments.length < MAX_TRANSCRIPT_SEGMENTS) {
      const result = await transcriptPageOf(
        id,
        { limit: transcriptPage, cursor, expectedRevision: expected ?? undefined },
        signal,
      );
      if (!result.ok) {
        // A server from before the one-request transcript refuses the large page.
        if (
          result.code === "validation_failed" &&
          cursor === undefined &&
          transcriptPage !== TRANSCRIPT_PAGE_OLD
        ) {
          transcriptPage = TRANSCRIPT_PAGE_OLD;
          continue;
        }
        return result;
      }
      // Later pages must come from the same revision as the first.
      expected ??= result.value.revision ?? null;
      segments.push(...result.value.segments);
      const next = result.value.nextCursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return { ok: true, value: { segments, revision: expected } };
  }

  return {
    lookup: (pageUrl: string, signal?: AbortSignal) =>
      call(
        "GET",
        `${routes.lookupImport.path}?${new URLSearchParams({ pageUrl })}`,
        LookupResponse,
        { timeoutMs: READ_TIMEOUT_MS, signal },
      ),
    createImport: (request: ImportRequest) =>
      call("POST", routes.createImport.path, CreateVideoResponse, {
        body: request,
        timeoutMs: IMPORT_TIMEOUT_MS[request.kind],
      }),
    getVideo: (id: string, signal?: AbortSignal) =>
      call("GET", path(routes.getVideo.path, { id }), VideoDetail, {
        timeoutMs: READ_TIMEOUT_MS,
        signal,
      }),
    readTranscript,
    /**
     * What a running transcription has recognised so far, after the position `after` (the `next`
     * of the previous answer, 0 to begin with). Empty, not an error, when there is none.
     */
    getTextSoFar: (id: string, after: number, signal?: AbortSignal) =>
      call(
        "GET",
        `${path(routes.getTextSoFar.path, { id })}?${new URLSearchParams({ after: String(after) })}`,
        TextSoFar,
        { timeoutMs: READ_TIMEOUT_MS, signal },
      ),
    getNotes: (id: string, signal?: AbortSignal) =>
      call("GET", path(routes.getNotes.path, { id }), Notes, {
        timeoutMs: READ_TIMEOUT_MS,
        signal,
      }),
    /** A Bilibili video's parts (分 P), as the server reads them, and which the person has. */
    listBilibiliParts: (pageUrl: string, signal?: AbortSignal) =>
      call(
        "GET",
        `${routes.listBilibiliParts.path}?${new URLSearchParams({ pageUrl })}`,
        BilibiliParts,
        { timeoutMs: READ_TIMEOUT_MS, signal },
      ),
    /** Hands every part of a Bilibili video over at once; the server fetches each one itself. */
    importBilibiliParts: (pageUrl: string) =>
      call("POST", routes.importBilibiliParts.path, BilibiliPartsImport, {
        body: { pageUrl },
        timeoutMs: ACTION_TIMEOUT_MS,
      }),
    /** Transcribe again: after a failure, or over a finished transcript. */
    retryVideo: (id: string) =>
      call("POST", path(routes.retryVideo.path, { id }), VideoSummary, {
        timeoutMs: ACTION_TIMEOUT_MS,
      }),
    /** Write the notes (again): when there are none, they failed, or the transcript changed. */
    regenerateNotes: (id: string) =>
      call("POST", path(routes.regenerateNotes.path, { id }), VideoSummary, {
        timeoutMs: ACTION_TIMEOUT_MS,
      }),
  };
}

export type Api = ReturnType<typeof createApi>;
