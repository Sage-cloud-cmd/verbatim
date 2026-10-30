import { INVITE_HEADER, type RouteDef, UPLOAD_LINK_HEADER } from "@verbatim/contract";
import { DomainError, type Library } from "@verbatim/core";
import { Hono } from "hono";
import { roleOf } from "./admin";
import { type Auth, openAuthPaths } from "./auth";
import { type Caller, createMount, errorBody, errorResponse } from "./http/mount";
import { mountRoutes, type RouteDeps } from "./http/routes";
import { mcpEndpoint } from "./mcp";

export type AppDeps = RouteDeps & {
  auth: Auth;
  library: Library;
  publicOrigin: string;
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

  // Better Auth serves sign-in, sign-out, session and password change; everything else it
  // would expose (sign-up, the admin plugin's endpoints) stays closed.
  app.all("/api/auth/*", async (c): Promise<Response> => {
    if (!openAuthPaths.has(c.req.path)) return c.json(errorBody("not_found", "没有这个接口"), 404);
    return deps.auth.handler(c.req.raw);
  });

  const mcp = mcpEndpoint({
    library: deps.library,
    tokens: deps.tokens.auth,
    uploadLinks: deps.uploadLinks.owner,
    publicOrigin: deps.publicOrigin,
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
    // An invitation's code, from its header only as well. Counted per address before it is
    // looked at; a malformed or unknown code is refused without saying which.
    if (route.access === "invite") {
      deps.invites.admit(request);
      const inviteId = deps.invites.byCode(request.headers.get(INVITE_HEADER));
      if (!inviteId) throw new DomainError("unauthorized", "邀请链接无效");
      return { via: "invite", inviteId };
    }
    const bearer = bearerToken(request);
    if (route.access === "extension" || (route.access === "session_or_extension" && bearer)) {
      const userId = bearer ? await deps.tokens.auth.userForToken("extension", bearer) : null;
      if (!userId) throw new DomainError("unauthorized", "令牌无效或已被撤销");
      return { userId, role: null, via: "token" };
    }
    const session = await deps.auth.api.getSession({ headers: request.headers });
    if (!session || session.user.banned) throw new DomainError("unauthorized", "请先登录");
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
