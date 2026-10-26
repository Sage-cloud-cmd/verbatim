import { XIAOE_APP_ID } from "@verbatim/core";
import { browser } from "wxt/browser";
import type { XiaoeShopLookup } from "../capture/pages";
import { PLATFORM_SCRIPT } from "../config";

// 小鹅通 shops on their own domains (`study.caomaoweilai.com`). The manifest cannot list them, so
// the person turns Verbatim on for such a site from the popup: its host permission is asked for
// then (`optional_host_permissions`), the platform script registered for it, and the shop id the
// page names kept here, because a lesson is known by its shop's 手机版 address
// (`xiaoeLessonUrl`) and nothing in the address of a shop's own domain says which shop it is.

/** `storage.local` key: `{ [host]: appId }`, nothing else. */
export const SHOPS_KEY = "xiaoeShops";
/** The registered platform script for these sites. */
export const SHOPS_SCRIPT_ID = "xiaoe-shops";
const MAX_SHOPS = 50;
const HOST = /^(?=.{4,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

export type Shops = Record<string, string>;

/** The stored table, with anything that is not a lowercase host and a shop id dropped. */
export function parseShops(value: unknown): Shops {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const shops: Shops = {};
  for (const [host, appId] of Object.entries(value).slice(0, MAX_SHOPS)) {
    if (HOST.test(host) && typeof appId === "string" && XIAOE_APP_ID.test(appId)) {
      shops[host] = appId;
    }
  }
  return shops;
}

/** `study.caomaoweilai.com` → `https://study.caomaoweilai.com/*`. */
export function shopPattern(host: string): string {
  return `https://${host}/*`;
}

/** The table as last read or written; the service worker starts over without it. */
let cache: Shops | null = null;

export async function readShops(): Promise<Shops> {
  if (cache === null) {
    const stored = await browser.storage.local.get(SHOPS_KEY);
    cache = parseShops(stored[SHOPS_KEY]);
  }
  return { ...cache };
}

async function writeShops(shops: Shops): Promise<void> {
  cache = parseShops(shops);
  await browser.storage.local.set({ [SHOPS_KEY]: cache });
}

/** A lookup for `recognizePage` and friends over the table as stored now. */
export async function shopLookup(): Promise<XiaoeShopLookup> {
  const shops = await readShops();
  return (host) => shops[host] ?? null;
}

/** Match patterns of the sites turned on, for the tab queries that cover video pages. */
export async function shopPatterns(): Promise<string[]> {
  return Object.keys(await readShops()).map(shopPattern);
}

/** Remembers `host` as the shop `appId`; false when either is malformed or the table is full. */
export async function addShop(host: string, appId: string): Promise<boolean> {
  const shops = await readShops();
  if (!HOST.test(host) || !XIAOE_APP_ID.test(appId)) return false;
  if (!(host in shops) && Object.keys(shops).length >= MAX_SHOPS) return false;
  await writeShops({ ...shops, [host]: appId });
  return true;
}

/**
 * Keeps the table and the registered platform script in step with the permissions the person
 * holds: a site whose permission was taken back (on chrome://extensions) is forgotten, and the
 * script runs on exactly the sites left. On browser start, install and update, and after a change.
 */
export async function syncShopScripts(): Promise<void> {
  const shops = await readShops();
  const kept: Shops = {};
  for (const [host, appId] of Object.entries(shops)) {
    if (await browser.permissions.contains({ origins: [shopPattern(host)] })) kept[host] = appId;
  }
  if (Object.keys(kept).length !== Object.keys(shops).length) await writeShops(kept);

  const matches = Object.keys(kept).map(shopPattern);
  const existing = await browser.scripting.getRegisteredContentScripts({ ids: [SHOPS_SCRIPT_ID] });
  if (matches.length === 0) {
    if (existing.length > 0) {
      await browser.scripting.unregisterContentScripts({ ids: [SHOPS_SCRIPT_ID] });
    }
    return;
  }
  const script = {
    id: SHOPS_SCRIPT_ID,
    matches,
    // WXT types script paths from files it generates at build time; see `sendToTab`.
    js: [PLATFORM_SCRIPT] as never[],
    runAt: "document_idle" as const,
  };
  if (existing.length > 0) await browser.scripting.updateContentScripts([script]);
  else await browser.scripting.registerContentScripts([script]);
}
