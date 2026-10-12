import { Password } from "@verbatim/contract";
import { passwordWeakness } from "@verbatim/core";
import type { Db } from "@verbatim/db";
import { resetPassword } from "./admin";
import type { Auth } from "./auth";
import { readJson } from "./http/mount";
import { RateLimiter } from "./rate-limit";
import type { SignInGuard } from "./sign-in-guard";

/** Sign-in and password bodies are a few short strings. */
const MAX_BODY_BYTES = 16 * 1024;
const MAX_EMAIL_LENGTH = 320;
/** Password checks one address may ask of `replace-weak-password` in a minute. */
const REPLACES_PER_MINUTE = 10;

/** Where a request came from: nginx overwrites this header (deploy/nginx-proxy.conf). */
function addressOf(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "direct";
}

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

function paused(retryAfterSeconds: number): Response {
  return refusal(
    429,
    "TOO_MANY_ATTEMPTS",
    `登录失败次数太多，这个账号的登录已暂停，请 ${waitText(retryAfterSeconds)}后再试。忘了密码可以请管理员重设。`,
    { "Retry-After": String(retryAfterSeconds) },
  );
}

/** What Better Auth's sign-in answers with once the password was right: a new session, and whose. */
type SignedIn = { token: string; user: { id: string; email: string; name: string } };

async function signedIn(response: Response): Promise<SignedIn> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { token?: unknown; user?: Record<string, unknown> | null } | null;
  const user = body?.user;
  if (
    typeof body?.token !== "string" ||
    typeof user?.id !== "string" ||
    typeof user.email !== "string" ||
    typeof user.name !== "string"
  ) {
    // The password cannot be judged without these, and an unjudged one must not sign anyone in.
    throw new Error("sign-in answered without a session token and its user");
  }
  return { token: body.token, user: { id: user.id, email: user.email, name: user.name } };
}

/**
 * Stands in front of the Better Auth endpoints that take a password. Sign-in gets a cap on
 * guesses per account. A password has to be hard to guess, as it does when an admin sets one: a
 * new one where it is set, and one that already exists at sign-in, the only moment the server
 * holds it (stored, it is a hash). `replace-weak-password` is ours, not Better Auth's: the way
 * out for someone sign-in turned away. Everything else passes straight through.
 */
export function createAuthGate(deps: { auth: Auth; guard: SignInGuard; db: Db }) {
  const { auth, guard, db } = deps;
  const replaces = new RateLimiter(REPLACES_PER_MINUTE, 60_000);

  /** Ends the one session a password check here has just made. */
  async function endSession(token: string): Promise<void> {
    await (await auth.$context).internalAdapter.deleteSession(token);
  }

  function failed(email: string, left: number): void {
    if (left === 0) console.warn(`sign-in paused for ${masked(email)}: too many failed attempts`);
  }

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
    if (!verdict.ok) return paused(verdict.retryAfterSeconds);
    const rememberMe = typeof body.rememberMe === "boolean" ? { rememberMe: body.rememberMe } : {};
    const response = await auth.handler(withBody(request, { email, password, ...rememberMe }));
    if (!response.ok) {
      failed(email, verdict.left);
      return response;
    }
    guard.clear(email);
    const { token, user } = await signedIn(response);
    const weak = passwordWeakness(password, user);
    if (!weak) return response;
    // The right password, set before passwords were checked. Better Auth's answer, and the
    // cookie on it, stops here; the session it stands for goes too.
    await endSession(token);
    // A page loaded before this existed shows these words as they are, and has no form to
    // replace the password with: they have to say how to get one.
    return refusal(
      403,
      "PASSWORD_TOO_WEAK",
      `这个密码${weak}，要先换一个才能登录。页面上没有出现换密码的输入框时，请刷新一次页面。`,
    );
  }

  async function replaceWeakPassword(request: Request): Promise<Response> {
    const body = await fields(request);
    const password = body?.password;
    const newPassword = body?.newPassword;
    if (
      typeof body?.email !== "string" ||
      typeof password !== "string" ||
      typeof newPassword !== "string" ||
      body.email.length > MAX_EMAIL_LENGTH
    ) {
      return refusal(400, "VALIDATION_ERROR", "请填写邮箱、现在的密码和新密码");
    }
    if (!Password.safeParse(newPassword).success) {
      return refusal(400, "VALIDATION_ERROR", "新密码需要 10 到 200 个字符");
    }
    const email = body.email.trim().toLowerCase();
    // Judged by what is known so far, before anything is counted: trying a few new passwords
    // that turn out too weak must not pause the account of the person who is replacing theirs.
    const early = passwordWeakness(newPassword, { email });
    if (early) return refusal(400, "PASSWORD_TOO_WEAK", `新密码${early}`);
    // Checking a password is slow on purpose, and the check below is not behind Better Auth's
    // own limit per address. Turned away here, a request is not a guess at any account either.
    if (!replaces.take(addressOf(request))) {
      return refusal(429, "TOO_MANY_ATTEMPTS", "换密码的请求太频繁，请一分钟后再试。", {
        "Retry-After": "60",
      });
    }
    const verdict = guard.begin(email);
    if (!verdict.ok) return paused(verdict.retryAfterSeconds);
    // Better Auth's own sign-in, so that the password and the account (disabled, unknown) are
    // judged exactly as there. Called directly: through its router this would draw on the few
    // sign-ins an address gets in ten seconds, which the sign-in before and the one after need.
    const checked = await auth.api.signInEmail({
      body: { email, password },
      headers: request.headers,
      asResponse: true,
    });
    if (!checked.ok) {
      failed(email, verdict.left);
      return checked;
    }
    guard.clear(email);
    const { token, user } = await signedIn(checked);
    await endSession(token);
    if (!passwordWeakness(password, user)) {
      return refusal(400, "VALIDATION_ERROR", "这个密码不用更换，请直接登录。");
    }
    const weak = passwordWeakness(newPassword, user);
    if (weak) return refusal(400, "PASSWORD_TOO_WEAK", `新密码${weak}`);
    await resetPassword(auth, db, user, newPassword);
    return Response.json({ ok: true });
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
    if (request.method === "POST" && path === "/api/auth/replace-weak-password") {
      return replaceWeakPassword(request);
    }
    return auth.handler(request);
  };
}
