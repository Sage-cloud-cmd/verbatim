// Better Auth's own endpoints (/api/auth/*): sign-in, sign-out, password change.
// Everything else goes through the contract client in ./client.ts.
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({ basePath: "/api/auth" });

type AuthErrorLike = { status?: number; code?: string; message?: string } | null | undefined;

/** Better Auth reports failures as `{ status, code, message }`; turn them into Chinese. */
export function describeAuthError(error: AuthErrorLike, fallback: string): string {
  if (!error) return fallback;
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "邮箱或密码不对，请重新输入。";
    case "BANNED_USER":
      return "这个账号已被停用，请联系管理员。";
    case "INVALID_PASSWORD":
      return "当前密码不对";
    case "PASSWORD_TOO_SHORT":
      return "新密码太短";
    case "PASSWORD_TOO_LONG":
      return "新密码太长";
    case "INVALID_EMAIL":
      return "邮箱格式不对";
    // These two are worded by our own server (apps/api auth-gate), in Chinese already.
    case "TOO_MANY_ATTEMPTS":
    case "PASSWORD_TOO_WEAK":
      return error.message ?? fallback;
  }
  if (error.status === 429) return "尝试太频繁，请稍后再试";
  if (error.status === 401) return "登录已过期，请重新登录";
  if (!error.status) return "网络连接失败，请检查网络后重试";
  return fallback;
}
