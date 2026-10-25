import { browser } from "wxt/browser";
import type { Settings } from "../lib/settings";

/** Where the refused token's fingerprint is kept, beside the settings in `storage.local`. */
export const REFUSED_KEY = "refusedToken";

export type RefusalStore = {
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

/**
 * Which server and token a refusal was about: 12 bytes of their SHA-256, never the token itself.
 * A token the website hands over later has another fingerprint, so pairing again needs no clean-up.
 */
export async function tokenFingerprint(settings: Settings): Promise<string> {
  const text = new TextEncoder().encode(`${settings.serverOrigin}\n${settings.token}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", text));
  return [...digest.slice(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * What the server last said about the stored token. A token it refused (401: deleted on the
 * website, or the account's tokens were cleared) is not "connected" any more as far as the website
 * is told (`bridgeStatus`), so the website's connect page pairs the extension again by itself. Any
 * request the server answers with that same token again clears it. Kept in storage, not memory:
 * the worker is stopped whenever it idles, and the website asks long after the refusal.
 */
export function createRefusals(store: RefusalStore) {
  return {
    async refused(settings: Settings): Promise<void> {
      await store.set(REFUSED_KEY, await tokenFingerprint(settings));
    },
    /** A request with these settings got its answer: whatever refusal is remembered is over. */
    async accepted(): Promise<void> {
      if ((await store.get(REFUSED_KEY)) !== undefined) await store.remove(REFUSED_KEY);
    },
    async isRefused(settings: Settings): Promise<boolean> {
      if (settings.token === "") return false;
      const remembered = await store.get(REFUSED_KEY);
      return typeof remembered === "string" && remembered === (await tokenFingerprint(settings));
    },
  };
}

export const refusals = createRefusals({
  get: async (key) => (await browser.storage.local.get(key))[key],
  set: (key, value) => browser.storage.local.set({ [key]: value }),
  remove: (key) => browser.storage.local.remove(key),
});
