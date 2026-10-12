// What Better Auth's endpoints, and the ones of ours beside them, say when they refuse: in Chinese,
// for the page. No client in this file, so it can be read without a browser around.
export type AuthErrorLike = { status?: number; code?: string; message?: string } | null | undefined;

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

const sentence = (text: string) => (/[。！？!?.]$/.test(text) ? text : `${text}。`);

/**
 * What the sign-in page does about a replacement that failed. `back`: the password sign-in
 * accepted a moment ago no longer opens this account, so there is nothing to replace and the
 * person is back at signing in. `newPassword`: the new password is what has to change, and the
 * words belong to its field; anything else (sign-in paused, no network) no typing there mends.
 */
export function describeReplaceError(error: AuthErrorLike): {
  message: string;
  back: boolean;
  banned: boolean;
  newPassword: boolean;
} {
  const message = sentence(describeAuthError(error, "保存失败，请稍后再试"));
  const told = { message, back: false, banned: false, newPassword: false };
  switch (error?.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return {
        ...told,
        message: "刚才的密码已经不对了，可能刚被改过。请重新登录，忘了密码请联系管理员重设。",
        back: true,
      };
    case "BANNED_USER":
      return { ...told, back: true, banned: true };
    case "PASSWORD_TOO_WEAK":
      return { ...told, newPassword: true };
    // This endpoint is ours alone, so what it says about a request it will not take is ours too.
    case "VALIDATION_ERROR":
      return error.message ? { ...told, message: sentence(error.message) } : told;
  }
  return told;
}
