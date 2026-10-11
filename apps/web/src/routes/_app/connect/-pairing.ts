// The token side of connecting the extension, apart from the page so it can be tested. (The `-`
// keeps the router from reading this file as a route.)
import type { TokenInfo } from "@verbatim/contract";
import type { ApiClient } from "../../../api/client";
import { isApiError } from "../../../api/errors";
import type { BrowserEnv } from "../../../lib/browser";

const systems = { mac: "macOS", windows: "Windows", other: null } as const;

/**
 * What a token made on this page is called, so the list in settings tells one browser's token
 * from another's: 「Chrome · macOS · 10/10」. The system is left out where it cannot be told.
 */
export function extensionTokenName(env: Pick<BrowserEnv, "name" | "os">, today = new Date()) {
  // A Chromium browser dressed as Chrome has no name of its own to show.
  const browser = env.name === "这个浏览器" ? "浏览器" : env.name;
  const day = `${today.getMonth() + 1}/${today.getDate()}`;
  return [browser, systems[env.os], day].filter(Boolean).join(" · ");
}

/**
 * The extension token to give up when a new one has no room: the one used longest ago, and
 * before any that was used, the oldest one never used. Null when there is none.
 */
export function tokenToReplace(tokens: readonly TokenInfo[]): TokenInfo | null {
  const time = (iso: string) => new Date(iso).getTime();
  const [first] = tokens
    .filter((token) => token.kind === "extension")
    .sort((a, b) => {
      if (a.lastUsedAt === null || b.lastUsedAt === null) {
        if (a.lastUsedAt !== b.lastUsedAt) return a.lastUsedAt === null ? -1 : 1;
        return time(a.createdAt) - time(b.createdAt);
      }
      return time(a.lastUsedAt) - time(b.lastUsedAt);
    });
  return first ?? null;
}

/**
 * A new extension token. Connecting again leaves the token before it behind (the extension never
 * says which one it holds), so the account fills up to its five; then the one used longest ago
 * makes room and the token is asked for once more. `replaced` is the token that went.
 */
export async function createExtensionToken(call: ApiClient, name: string) {
  const create = () => call("createToken", { body: { name, kind: "extension" } });
  try {
    return { created: await create(), replaced: null };
  } catch (full) {
    if (!isApiError(full, "limit_reached")) throw full;
    const replaced = tokenToReplace((await call("listTokens")).tokens);
    if (!replaced) throw full;
    await call("deleteToken", { params: { id: replaced.id } });
    return { created: await create(), replaced };
  }
}
