import {
  type AuthInfo,
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import type { Library, TokenAuth, UploadLinks } from "@verbatim/core";
import { createRateLimiter } from "./rate-limit";
import { buildMcpServer } from "./server";
import type { ToolContext } from "./tools";

export type McpDeps = {
  library: Library;
  tokens: TokenAuth;
  uploadLinks: UploadLinks;
  /** e.g. `https://verbatim.example.com`; tool text links to `${publicOrigin}/videos/:id`. */
  publicOrigin: string;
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

/**
 * Older clients (DeepTutor 1.6.12 among them) speak the 2025-era streamable HTTP protocol. They are
 * served statelessly with plain JSON responses, exactly like the previous server: no session, no
 * SSE, nothing for a proxy to buffer. The transport insists the client accepts both JSON and SSE
 * even when it only ever answers JSON, so a client that lists only one of them is let through too.
 */
async function serveLegacy(request: Request, ctx: ToolContext): Promise<Response> {
  if (request.method !== "POST") {
    return json(
      405,
      { jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null },
      { Allow: "POST" },
    );
  }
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
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(forwarded);
  } finally {
    await server.close();
  }
}

/**
 * Serves every request to `/mcp`. The server lane mounts it (`app.all("/mcp", …)`).
 *
 * Only `Authorization: Bearer <mcp token>` is accepted — no cookies and no CORS headers, so a web
 * page cannot ride on anyone's session. Each person may make 120 requests a minute.
 */
export function mcpEndpoint(deps: McpDeps): (request: Request) => Promise<Response> {
  const limiter = createRateLimiter({ limit: REQUESTS_PER_MINUTE, windowMs: 60_000 });
  const context = (userId: string): ToolContext => ({
    library: deps.library,
    uploadLinks: deps.uploadLinks,
    userId,
    publicOrigin: deps.publicOrigin,
  });
  // 2026-07-28 clients: one exchange per request. The tools emit no progress or log messages, so
  // the default `auto` mode always answers with a single JSON body.
  const modern = createMcpHandler(
    ({ authInfo }) => {
      const userId = authInfo?.extra?.userId;
      if (typeof userId !== "string")
        throw new Error("MCP request reached the server unauthenticated");
      return buildMcpServer(context(userId));
    },
    { legacy: "reject" },
  );

  return async (request) => {
    const token = bearerToken(request);
    if (!token) return unauthorized(false);
    const userId = await deps.tokens.userForToken("mcp", token);
    if (!userId) return unauthorized(true);

    const verdict = limiter(userId);
    if (!verdict.ok) {
      return json(
        429,
        {
          error: {
            code: "limit_reached",
            message: "MCP 请求太频繁：每人每分钟最多 120 次，请稍后再试。",
          },
        },
        { "Retry-After": String(verdict.retryAfterSeconds) },
      );
    }

    if (await isLegacyRequest(request)) return serveLegacy(request, context(userId));
    // `token` is required by the type but never read: identity travels in `extra.userId`.
    const authInfo: AuthInfo = { token: "", clientId: "verbatim", scopes: [], extra: { userId } };
    return modern.fetch(request, { authInfo });
  };
}
