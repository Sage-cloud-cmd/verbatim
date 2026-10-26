import { type Browser, browser } from "wxt/browser";
import {
  isXiaoeOfficialHost,
  recognizePage,
  xiaoeCommunityPage,
  xiaoeCoursePage,
} from "../capture/pages";
import type { Result } from "../lib/api";
import { syncActionPopup } from "./action";
import { probeXiaoeShop } from "./page-scripts";
import { sendToTab } from "./tabs";
import { addShop, readShops, shopLookup, shopPattern, syncShopScripts } from "./xiaoe-shops";

// Turning Verbatim on for a 小鹅通 shop on its own domain. The popup asks for the site's host
// permission in the person's click (only a user gesture may), then asks the background to finish:
// read which shop the page belongs to, remember it, run the platform script there from now on, and
// open the panel on the page in front of the person.

/** The tab's https host when the page is not one the manifest or the table already covers. */
function candidateHost(url: string | undefined, shops: Record<string, string>): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== "https:" || parsed.port !== "" || parsed.username !== "") return null;
    if (isXiaoeOfficialHost(host) || host in shops) return null;
    // Every 小鹅通 course and lesson page is under `/p/`; anything else is not worth a probe.
    return parsed.pathname.startsWith("/p/") ? host : null;
  } catch {
    return null;
  }
}

/** What the page says about itself, read in its main world; nothing when it cannot be read. */
async function probe(tabId: number): Promise<{ xiaoe: boolean; appId: string | null }> {
  try {
    const [result] = await browser.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: probeXiaoeShop,
    });
    const value = result?.result as { xiaoe?: unknown; appId?: unknown } | null | undefined;
    return {
      xiaoe: value?.xiaoe === true,
      appId: typeof value?.appId === "string" ? value.appId : null,
    };
  } catch {
    return { xiaoe: false, appId: null };
  }
}

/**
 * For the popup, which opened with the toolbar click and so may read the tab (`activeTab`): the
 * host of a 小鹅通 shop's own domain that Verbatim is not on yet; null for any other page.
 */
export async function xiaoeSiteOf(tab: Browser.tabs.Tab | null): Promise<string | null> {
  if (tab?.id === undefined) return null;
  const host = candidateHost(tab.url, await readShops());
  if (host === null) return null;
  return (await probe(tab.id)).xiaoe ? host : null;
}

/**
 * After the person granted the tab's site: remember its shop, run the platform script there, and
 * open the panel when the page is a lesson or a course. The site is the tab's own; the popup only
 * names the tab.
 */
export async function enableXiaoeSite(tabId: number): Promise<Result<{ panel: boolean }>> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const host = candidateHost(tab?.url, await readShops());
  if (!tab || host === null) {
    // Already on (another tab got there first) or not a page this applies to.
    const known = tab?.url ? new URL(tab.url).hostname.toLowerCase() in (await readShops()) : false;
    return known ? openHere(tab) : { ok: false, message: "这个页面不是小鹅通的课，没有启用。" };
  }
  if (!(await browser.permissions.contains({ origins: [shopPattern(host)] }))) {
    return { ok: false, message: "没有得到这个网站的权限，没有启用。" };
  }
  const found = await probe(tabId);
  if (!found.xiaoe || found.appId === null) {
    return { ok: false, message: "读不出这是哪家小鹅通店铺。请刷新页面后再试。" };
  }
  if (!(await addShop(host, found.appId))) {
    return { ok: false, message: "启用的网站太多了，没有启用。" };
  }
  await syncShopScripts();
  return openHere(tab);
}

/** The toolbar button goes back to toggling the panel, which opens if the page has one. */
async function openHere(tab: Browser.tabs.Tab | null): Promise<Result<{ panel: boolean }>> {
  if (tab?.id === undefined) return { ok: true, value: { panel: false } };
  await syncActionPopup(tab).catch(() => undefined);
  const shops = await shopLookup();
  if (
    !recognizePage(tab.url, shops) &&
    !xiaoeCoursePage(tab.url, shops) &&
    !xiaoeCommunityPage(tab.url)
  ) {
    return { ok: true, value: { panel: false } };
  }
  const answer = await sendToTab<Result<null>>(tab.id, { type: "open_panel" });
  return { ok: true, value: { panel: answer?.ok === true } };
}
