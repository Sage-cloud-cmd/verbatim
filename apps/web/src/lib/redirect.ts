/** Only same-origin paths may be used as a post-login target. */
export function safeRedirect(target: unknown): string {
  if (typeof target !== "string") return "/";
  if (!target.startsWith("/") || target.startsWith("//") || target.startsWith("/\\")) return "/";
  if (target.startsWith("/login")) return "/";
  return target;
}

/** Whether a post-login target is the way into DeepTutor (`/sso/deeptutor`, with or without `next`). */
export function leadsToDeepTutor(target: string): boolean {
  return /^\/sso\/deeptutor\/?(?:[?#]|$)/.test(target);
}
