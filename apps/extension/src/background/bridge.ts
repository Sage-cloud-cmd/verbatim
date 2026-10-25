import { browser } from "wxt/browser";
import { BRIDGE_SCRIPT, DEFAULT_SERVER, originMatchPattern } from "../config";
import { isBuiltInServer, normalizeServerOrigin } from "../lib/origin";
import { plausibleToken, readSettings, writeSettings } from "../lib/settings";
import { refusals } from "./refusals";

const CUSTOM_BRIDGE_ID = "verbatim-bridge-custom";

/**
 * The manifest runs the pairing bridge on the built-in server origins. A server the person chose
 * in the options page gets the same script registered at runtime, once its host permission has
 * been granted.
 */
export async function syncBridgeScript(): Promise<void> {
  const { serverOrigin } = await readSettings();
  const existing = await browser.scripting.getRegisteredContentScripts({ ids: [CUSTOM_BRIDGE_ID] });
  if (existing.length > 0) {
    await browser.scripting.unregisterContentScripts({ ids: [CUSTOM_BRIDGE_ID] });
  }
  if (isBuiltInServer(serverOrigin)) return;
  // Match patterns cannot name a port; the bridge itself only pairs with the exact origin.
  const pattern = originMatchPattern(serverOrigin);
  if (!(await browser.permissions.contains({ origins: [pattern] }))) return;
  await browser.scripting.registerContentScripts([
    { id: CUSTOM_BRIDGE_ID, matches: [pattern], js: [BRIDGE_SCRIPT], runAt: "document_start" },
  ]);
}

/** The origin of a bridge message, if it comes from a page that may pair with the extension. */
function bridgeOrigin(senderUrl: string | undefined): string | null {
  if (!senderUrl) return null;
  try {
    return normalizeServerOrigin(new URL(senderUrl).origin);
  } catch {
    return null;
  }
}

/**
 * `verbatim.ping`: paired means a token is stored for exactly this page's server, and the server
 * has not refused it since it last accepted it. A refused token reads as not connected, so the
 * website's connect page pairs again by itself instead of saying 「扩展已连接」.
 */
export async function bridgeStatus(senderUrl: string | undefined): Promise<{ paired: boolean }> {
  const origin = bridgeOrigin(senderUrl);
  const settings = await readSettings();
  const stored = origin !== null && settings.token !== "" && settings.serverOrigin === origin;
  return { paired: stored && !(await refusals.isRefused(settings)) };
}

/**
 * `verbatim.pair`: store the token for the page's server. Only the configured server and the
 * built-in default may pair — any other page on localhost could otherwise hand the extension a
 * token for a server of its own and receive the person's imports.
 */
export async function bridgePair(
  senderUrl: string | undefined,
  token: unknown,
): Promise<{ ok: boolean }> {
  const origin = bridgeOrigin(senderUrl);
  const settings = await readSettings();
  const allowed =
    origin !== null &&
    (origin === settings.serverOrigin || origin === new URL(DEFAULT_SERVER).origin);
  if (!allowed || !plausibleToken(token)) return { ok: false };
  await writeSettings({ serverOrigin: origin, token });
  return { ok: true };
}
