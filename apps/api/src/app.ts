import { type RouteDef, UPLOAD_LINK_HEADER } from "@verbatim/contract";
import { DomainError, type Library } from "@verbatim/core";
import { Hono } from "hono";
import { roleOf } from "./admin";
import { type Auth, openAuthPaths } from "./auth";
import { createAuthGate } from "./auth-gate";
import { type Caller, createMount, errorBody, errorResponse } from "./http/mount";
import { mountRoutes, type RouteDeps } from "./http/routes";
import { dbPipeline, mcpEndpoint } from "./mcp";
import type { SignInGuard } from "./sign-in-guard";

export type AppDeps = RouteDeps & {
  auth: Auth;
  signInGuard: SignInGuard;
  library: Library;
  publicOrigin: string;
  /** How long an MCP call holds on for a transcript by default, in seconds. */
  mcpWaitSeconds: number;
  /** Aborts when the API is told to stop, so that MCP calls holding on answer at once. */
  stopping?: AbortSignal | undefined;
  /** Origins whose pages may make cookie-authenticated writes (the public origin included). */
  trustedOrigins: string[];
  checkResponses: boolean;
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Subtitle imports are the largest JSON bodies (up to 20 000 segments). */
const MAX_JSON_BYTES = 32 * 1024 * 1024;

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
  return match?.[1] ?? null;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const trusted = new Set(deps.trustedOrigins);

  app.onError((error, c) => {
    if (error instanceof DomainError) return errorResponse(c, error);
    console.error(`${c.req.method} ${c.req.path} failed:`, error);
    return c.json(errorBody("internal", "服务器出错了，请稍后再试"), 500);
  });
  app.notFound((c) => c.json(errorBody("not_found", "没有这个接口"), 404));

  // Checking a session may renew it: once it is a day old Better Auth extends it and issues its
  // cookie again with a new lifetime. That cookie leaves on whatever answers the request, an
  // error included; dropped, the browser's copy runs out a week after sign-in however often the
  // site is used. An answer that carries a cookie is for this one exchange: no cache keeps it,
  // whatever the route said about keeping it (a cover or a transcript is simply asked for again).
  const renewedCookies = new WeakMap<Request, string[]>();
  app.use("/api/*", async (c, next) => {
    await next();
    const cookies = renewedCookies.get(c.req.raw) ?? [];
    if (cookies.length === 0) return;
    for (const cookie of cookies) c.res.headers.append("Set-Cookie", cookie);
    c.res.headers.set("Cache-Control", "no-store");
  });

  // Better Auth serves sign-in, sign-out, session and password change; everything else it
  // would expose (sign-up, the admin plugin's endpoints) stays closed.
  const authGate = createAuthGate({ auth: deps.auth, guard: deps.signInGuard, db: deps.db });
  app.all("/api/auth/*", async (c): Promise<Response> => {
    if (!openAuthPaths.has(c.req.path)) return c.json(errorBody("not_found", "没有这个接口"), 404);
    return authGate(c.req.raw, c.req.path);
  });

  const mcp = mcpEndpoint({
    library: deps.library,
    tokens: deps.tokens.auth,
    uploadLinks: deps.uploadLinks.owner,
    pipeline: dbPipeline(deps.db),
    publicOrigin: deps.publicOrigin,
    defaultWaitSeconds: deps.mcpWaitSeconds,
    stopping: deps.stopping,
    checkOutputs: deps.checkResponses,
  });
  app.all("/mcp", (c) => mcp(c.req.raw));

  async function authenticate(route: RouteDef, request: Request): Promise<Caller | null> {
    if (route.access === "public") return null;
    // Only from the header: a code in the address would end up in proxy logs and history.
    // Custom headers also keep other sites out (no CORS here, so they cannot send one).
    if (route.access === "upload_link") {
      const link = deps.uploadLinks.byCode(request.headers.get(UPLOAD_LINK_HEADER));
      if (!link) throw new DomainError("unauthorized", "上传链接无效");
      return { userId: link.userId, role: null, via: "upload_link", linkId: link.id };
    }
    const bearer = bearerToken(request);
    if (route.access === "extension" || (route.access === "session_or_extension" && bearer)) {
      const userId = bearer ? await deps.tokens.auth.userForToken("extension", bearer) : null;
      if (!userId) throw new DomainError("unauthorized", "令牌无效或已被撤销");
      return { userId, role: null, via: "token" };
    }
    const { response: session, headers } = await deps.auth.api.getSession({
      headers: request.headers,
      returnHeaders: true,
    });
    if (!session || session.user.banned) throw new DomainError("unauthorized", "请先登录");
    renewedCookies.set(request, headers.getSetCookie());
    const role = roleOf(session.user);
    if (route.access === "admin" && role !== "admin") {
      throw new DomainError("forbidden", "需要管理员权限");
    }
    // Cookies are SameSite=Lax already; this also refuses writes from untrusted pages that
    // manage to send them (browsers always attach Origin to cross-origin writes).
    const origin = request.headers.get("origin");
    if (!SAFE_METHODS.has(request.method) && origin && !trusted.has(origin)) {
      throw new DomainError("forbidden", "请求来源不受信任");
    }
    return { userId: session.user.id, role, via: "session" };
  }

  const mount = createMount(app, {
    authenticate,
    checkResponses: deps.checkResponses,
    maxJsonBytes: MAX_JSON_BYTES,
  });
  mountRoutes(mount, deps);
  return app;
}
