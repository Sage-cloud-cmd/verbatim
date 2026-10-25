import {
  type AuthInfo,
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import type { McpToolName } from "@verbatim/contract";
import type { Library, TokenAuth, UploadLinks } from "@verbatim/core";
import type { Pipeline } from "./pipeline";
import { createRateLimiter } from "./rate-limit";
import { buildMcpServer } from "./server";
import { reportsProgress, type ToolContext } from "./tools";
import type { ProgressLog, WaitClock, WaitSeries } from "./wait";

export { dbPipeline } from "./pipeline";

export type McpDeps = {
  library: Library;
  tokens: TokenAuth;
  uploadLinks: UploadLinks;
  /** What the waiting tools know about the work behind a video (`dbPipeline(db)` on the server). */
  pipeline: Pipeline;
  /** e.g. `https://verbatim.example.com`; tool text links to `${publicOrigin}/videos/:id`. */
  publicOrigin: string;
  /** Seconds a call holds on for a transcript when it does not pass `wait_seconds`. */
  defaultWaitSeconds: number;
  /** Time and sleep for that waiting; tests replace it so that nothing really waits. */
  clock?: WaitClock | undefined;
  /**
   * Aborts when the API is told to stop. Calls that are holding on for a transcript or an upload
   * then answer at once with what they know, instead of keeping the shutdown waiting for them.
   */
  stopping?: AbortSignal | undefined;
  /** See `ToolContext.checkOutputs`. */
  checkOutputs?: boolean | undefined;
};

const REQUESTS_PER_MINUTE = 120;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function unauthorized(tokenGiven: boolean): Response {
  return json(
    401,
    {
      error: {
        code: "unauthorized",
        message: "需要 MCP 令牌：请求头 Authorization: Bearer <令牌>。令牌在 Verbatim 设置页创建。",
      },
    },
    { "WWW-Authenticate": tokenGiven ? 'Bearer error="invalid_token"' : "Bearer" },
  );
}

function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") ?? "");
  return match?.[1] ?? null;
}

/** The JSON-RPC method of a request that is one message (not a batch), read from a copy. */
async function rpcMethod(request: Request): Promise<unknown> {
  try {
    const message = JSON.parse(await request.clone().text()) as { method?: unknown } | null;
    return message?.method;
  } catch {
    return undefined;
  }
}

/**
 * What a tool call over the per-person limit is answered with, as that tool's error: the request
 * itself is fine, and a client such as DeepTutor drops its whole connection over an HTTP error
 * and waits to make it again. Nothing more should be called in this turn.
 */
function overLimitText(retryAfterSeconds: number): string {
  return `MCP 请求太频繁：每人每分钟最多 ${REQUESTS_PER_MINUTE} 次，这次调用没有执行。下一步：这一轮不要再调用 Verbatim 的工具，告诉用户请求太多了，请他 ${retryAfterSeconds} 秒后再问。`;
}

/**
 * Whether the request is one call of a tool that reports progress, from a client that asked for
 * it (`_meta.progressToken`) and can read an event stream. The body is read from a copy, so the
 * request itself stays whole for the transport; `isLegacyRequest` has already turned away bodies
 * over the transport's size limit. Everything else (other methods and tools, batches, a body that
 * is not JSON) is not, and is answered the way it always was.
 */
async function asksForProgress(request: Request): Promise<boolean> {
  if (!request.headers.get("accept")?.includes("text/event-stream")) return false;
  try {
    const message = JSON.parse(await request.clone().text()) as {
      method?: unknown;
      params?: { name?: unknown; _meta?: { progressToken?: unknown } };
    } | null;
    if (message?.method !== "tools/call") return false;
    if (!reportsProgress.has(message.params?.name as McpToolName)) return false;
    const token = message.params?._meta?.progressToken;
    return typeof token === "string" || typeof token === "number";
  } catch {
    return false;
  }
}

/**
 * Older clients (DeepTutor 1.6.12 among them) speak the 2025-era streamable HTTP protocol. They are
 * served statelessly: no session, one server instance per request. The answer is plain JSON, with
 * nothing for a proxy to buffer, except for a call that asked a waiting tool for progress: that
 * one is answered as an event stream, so that the progress notifications reach the client while
 * the tool is still holding on, followed by the result. The transport insists the client accepts
 * both JSON and SSE whichever it answers with, so a client that lists only one is let through too.
 */
async function serveLegacy(request: Request, ctx: ToolContext): Promise<Response> {
  if (request.method !== "POST") {
    return json(
      405,
      { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
      { Allow: "POST" },
    );
  }
  const streaming = await asksForProgress(request);
  const accept = request.headers.get("accept") ?? "";
  let forwarded = request;
  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
    const headers = new Headers(request.headers);
    headers.set("accept", "application/json, text/event-stream");
    forwarded = new Request(request, { headers });
  }
  const server = buildMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: !streaming,
  });
  await server.connect(transport);

  // The tool may still be running when this function returns (a stream is answered before its
  // result exists), so the server is closed by whichever comes first: the answer being complete,
  // or the client going away. Closing it aborts the tool's signal, which is what stops a call
  // that is holding on for a transcript.
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    server.close().catch(() => {});
  };
  const gone = new Promise<Response>((resolve) => {
    const leave = () => {
      close();
      resolve(new Response(null, { status: 499 }));
    };
    if (request.signal.aborted) leave();
    else request.signal.addEventListener("abort", leave, { once: true });
  });
  let response: Response;
  try {
    response = await Promise.race([transport.handleRequest(forwarded), gone]);
  } catch (error) {
    close();
    throw error;
  }
  // One JSON body, or a refusal before any tool ran (a bad header, an unsupported version).
  if (response.body === null || !response.headers.get("content-type")?.includes("event-stream")) {
    close();
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          close();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (error) {
        close();
        controller.error(error);
      }
    },
    async cancel(reason) {
      close();
      await reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

/**
 * Serves every request to `/mcp`. The server lane mounts it (`app.all("/mcp", …)`).
 *
 * Only `Authorization: Bearer <mcp token>` is accepted — no cookies and no CORS headers, so a web
 * page cannot ride on anyone's session. Each person may make 120 requests a minute; a tool call
 * past that is answered as that tool's error (HTTP 200), anything else with 429.
 */
export function mcpEndpoint(deps: McpDeps): (request: Request) => Promise<Response> {
  const limiter = createRateLimiter({ limit: REQUESTS_PER_MINUTE, windowMs: 60_000 });
  const progressLog: ProgressLog = new Map();
  const waitSeries: WaitSeries = new Map();
  const context = (userId: string, refusal?: string): ToolContext => ({
    refusal,
    library: deps.library,
    uploadLinks: deps.uploadLinks,
    pipeline: deps.pipeline,
    userId,
    publicOrigin: deps.publicOrigin,
    defaultWaitSeconds: deps.defaultWaitSeconds,
    clock: deps.clock,
    progressLog,
    waitSeries,
    stopping: deps.stopping,
    checkOutputs: deps.checkOutputs,
  });
  // 2026-07-28 clients: one exchange per request, in the default `auto` mode. A call answers with
  // a single JSON body unless its tool reports progress (transcribe_video and get_video_status do,
  // for a request that carries a progress token); the first notification turns the response into
  // an event stream that ends with the result. The handler closes the exchange itself, and aborts
  // the tool's signal, when the client disconnects.
  const modern = createMcpHandler(
    ({ authInfo }) => {
      const userId = authInfo?.extra?.userId;
      if (typeof userId !== "string")
        throw new Error("MCP request reached the server unauthenticated");
      const refusal = authInfo?.extra?.refusal;
      return buildMcpServer(context(userId, typeof refusal === "string" ? refusal : undefined));
    },
    { legacy: "reject" },
  );

  return async (request) => {
    const token = bearerToken(request);
    if (!token) return unauthorized(false);
    const userId = await deps.tokens.userForToken("mcp", token);
    if (!userId) return unauthorized(true);

    const verdict = limiter(userId);
    // A tool call over the limit is served, as an error of that tool that runs nothing; anything
    // else (connecting, listing the tools) is refused at the door.
    let refusal: string | undefined;
    if (!verdict.ok) {
      if ((await rpcMethod(request)) !== "tools/call") {
        return json(
          429,
          {
            error: {
              code: "limit_reached",
              message: `MCP 请求太频繁：每人每分钟最多 ${REQUESTS_PER_MINUTE} 次，请稍后再试。`,
            },
          },
          { "Retry-After": String(verdict.retryAfterSeconds) },
        );
      }
      refusal = overLimitText(verdict.retryAfterSeconds);
    }

    if (await isLegacyRequest(request)) return serveLegacy(request, context(userId, refusal));
    // `token` is required by the type but never read: identity travels in `extra.userId`.
    const authInfo: AuthInfo = {
      token: "",
      clientId: "verbatim",
      scopes: [],
      extra: { userId, ...(refusal ? { refusal } : {}) },
    };
    return modern.fetch(request, { authInfo });
  };
}
