import { browser } from "wxt/browser";
import { DEFAULT_SERVER } from "../config";
import { normalizeServerOrigin } from "./origin";

/** Which Verbatim server, and the extension token for it. Lives in `storage.local` only. */
export type Settings = { serverOrigin: string; token: string };

export async function readSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(["serverOrigin", "token"]);
  const origin =
    typeof stored.serverOrigin === "string" ? normalizeServerOrigin(stored.serverOrigin) : null;
  return {
    serverOrigin: origin ?? DEFAULT_SERVER,
    token: typeof stored.token === "string" ? stored.token : "",
  };
}

export async function writeSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set(settings);
}

/** Tokens are opaque; accept only something that could be one, never a pasted paragraph. */
export function plausibleToken(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{8,500}$/.test(value);
}
