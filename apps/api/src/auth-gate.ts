import { passwordWeakness } from "@verbatim/core";
import type { Auth } from "./auth";
import { readJson } from "./http/mount";
import type { SignInGuard } from "./sign-in-guard";

/** Sign-in and password-change bodies are a few short strings. */
const MAX_BODY_BYTES = 16 * 1024;
const MAX_EMAIL_LENGTH = 320;

/** The shape of Better Auth's own failures, so its client reports these the same way. */
function refusal(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json({ code, message }, { status, headers });
}

async function fields(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = await readJson(request, MAX_BODY_BYTES);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The same request carrying exactly `body`. Better Auth also reads form-encoded bodies; handing
 * it only what was judged here leaves no second way to phrase a request that skips the checks.
 */
function withBody(request: Request, body: unknown): Request {
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Request(request.url, { method: request.method, headers, body: JSON.stringify(body) });
}

function waitText(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes > 90 ? `${Math.ceil(minutes / 60)} 小时` : `${minutes} 分钟`;
}

/** Enough of an email to tell accounts apart in the log, with nothing a caller can forge a line with. */
function masked(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 2)}***@${domain}`.replace(/[^\w.@*-]/g, "?");
}

/**
 * Stands in front of the two Better Auth endpoints that take a password: sign-in gets a cap on
 * guesses per account, and a new password has to be hard to guess, as it does when an admin
 * sets one. Everything else passes straight through.
 */
export function createAuthGate(deps: { auth: Auth; guard: SignInGuard }) {
  const { auth, guard } = deps;

  async function signIn(request: Request): Promise<Response> {
    const body = await fields(request);
    const password = body?.password;
    if (
      typeof body?.email !== "string" ||
      typeof password !== "string" ||
      body.email.length > MAX_EMAIL_LENGTH
    ) {
      return refusal(400, "VALIDATION_ERROR", "请填写邮箱和密码");
    }
    // Counted and checked under one spelling: Better Auth gets the email as the guard saw it.
    const email = body.email.trim().toLowerCase();
    const verdict = guard.begin(email);
    if (!verdict.ok) {
      return refusal(
        429,
        "TOO_MANY_ATTEMPTS",
        `登录失败次数太多，这个账号的登录已暂停，请 ${waitText(verdict.retryAfterSeconds)}后再试。忘了密码可以请管理员重设。`,
        { "Retry-After": String(verdict.retryAfterSeconds) },
      );
    }
    const rememberMe = typeof body.rememberMe === "boolean" ? { rememberMe: body.rememberMe } : {};
    const response = await auth.handler(withBody(request, { email, password, ...rememberMe }));
    if (response.ok) guard.clear(email);
    else if (verdict.left === 0)
      console.warn(`sign-in paused for ${masked(email)}: too many failed attempts`);
    return response;
  }

  async function changePassword(request: Request): Promise<Response> {
    const body = await fields(request);
    if (!body) return refusal(400, "VALIDATION_ERROR", "请求内容不合法");
    if (typeof body.newPassword === "string") {
      const session = await auth.api.getSession({ headers: request.headers });
      const weak = session ? passwordWeakness(body.newPassword, session.user) : null;
      if (weak) return refusal(400, "PASSWORD_TOO_WEAK", `新密码${weak}`);
    }
    return auth.handler(withBody(request, body));
  }

  return (request: Request, path: string): Promise<Response> => {
    if (request.method === "POST" && path === "/api/auth/sign-in/email") return signIn(request);
    if (request.method === "POST" && path === "/api/auth/change-password") {
      return changePassword(request);
    }
    return auth.handler(request);
  };
}
