import { type Browser, browser } from "wxt/browser";
import {
  ALL_PLATFORM_MATCHES,
  BRIDGE_SCRIPT,
  CONNECT_PATH,
  DEFAULT_SERVER,
  originMatchPattern,
  PLATFORM_SCRIPT,
} from "../config";
import { readSettings } from "../lib/settings";
import { shopPatterns, syncShopScripts } from "./xiaoe-shops";

type Page = { id: number; windowId: number; url: URL; lastAccessed: number };

function pageOf(tab: Browser.tabs.Tab): Page | null {
  if (tab.id === undefined || !tab.url) return null;
  try {
    return {
      id: tab.id,
      windowId: tab.windowId,
      url: new URL(tab.url),
      lastAccessed: tab.lastAccessed ?? 0,
    };
  } catch {
    return null;
  }
}

/** Open tabs of these exact origins (a match pattern cannot name the port). */
async function serverPages(origins: string[]): Promise<Page[]> {
  const tabs = await browser.tabs.query({ url: [...new Set(origins.map(originMatchPattern))] });
  return tabs
    .map(pageOf)
    .filter((page): page is Page => page !== null && origins.includes(page.url.origin));
}

async function inject(tabId: number, file: string): Promise<void> {
  await browser.scripting
    // WXT types script paths from files it generates at build time; see `sendToTab`.
    .executeScript({ target: { tabId }, files: [file] as never[] })
    .catch(() => undefined);
}

/** Brings the install page forward, the most recently used one if several are open, or opens it. */
async function showConnectPage(serverOrigin: string, open: Page[]): Promise<void> {
  const [page] = open
    .filter((p) => p.url.origin === serverOrigin && p.url.pathname.startsWith(CONNECT_PATH))
    .sort((a, b) => b.lastAccessed - a.lastAccessed);
  if (!page) {
    await browser.tabs.create({ url: `${serverOrigin}${CONNECT_PATH}` });
    return;
  }
  await browser.tabs.update(page.id, { active: true });
  await browser.windows.update(page.windowId, { focused: true });
}

/**
 * Content scripts in the manifest only reach pages loaded after the extension was installed,
 * updated or reloaded. So the pairing bridge goes into the Verbatim tabs already open — the install
 * page sees the new extension, or its new version, right away — and the platform script into open
 * video tabs, whose launcher and panel then work without a refresh (an orphaned copy steps down
 * for it). A first install also brings the install page forward, which then connects by itself;
 * an update never opens anything.
 */
export async function afterInstall(reason: string): Promise<void> {
  if (reason !== "install" && reason !== "update") return;
  const { serverOrigin } = await readSettings();
  // The built-in server may pair too (see `bridgePair`), whichever server is configured.
  const servers = await serverPages([serverOrigin, new URL(DEFAULT_SERVER).origin]);
  // 小鹅通 shops on their own domains count as video sites once turned on, and still granted.
  await syncShopScripts().catch(() => undefined);
  const videos = await browser.tabs.query({
    url: [...ALL_PLATFORM_MATCHES, ...(await shopPatterns())],
  });
  await Promise.all([
    ...servers.map((page) => inject(page.id, BRIDGE_SCRIPT)),
    ...videos.map((tab) =>
      tab.id === undefined || tab.discarded ? undefined : inject(tab.id, PLATFORM_SCRIPT),
    ),
  ]);
  if (reason === "install") await showConnectPage(serverOrigin, servers);
}
