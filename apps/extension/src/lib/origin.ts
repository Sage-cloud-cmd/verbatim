import { BUILT_IN_SERVER_PATTERNS, originMatchPattern } from "../config";

/**
 * A Verbatim server address the extension may send a token to: `https://` anywhere, plain
 * `http://` only on this computer (the token would otherwise cross the network in clear text).
 * Returns the bare origin, or null.
 */
export function normalizeServerOrigin(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && url.hostname === "localhost") return url.origin;
  return null;
}

/** Whether the manifest already grants this server; otherwise it needs a runtime permission. */
export function isBuiltInServer(origin: string): boolean {
  return BUILT_IN_SERVER_PATTERNS.includes(originMatchPattern(origin));
}
