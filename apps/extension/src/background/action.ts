import { type Browser, browser } from "wxt/browser";
import {
  recognizePage,
  type XiaoeShopLookup,
  xiaoeCommunityPage,
  xiaoeCoursePage,
} from "../capture/pages";
import { coursePage } from "../capture/xuecheng";
import type { Result } from "../lib/api";
import { sendToTab } from "./tabs";
import { shopLookup } from "./xiaoe-shops";

const POPUP = "popup.html";

/**
 * The toolbar button shows the popup, except on a single video's page and a 学丞 or 小鹅通 course
 * page: there it opens and closes the in-page panel directly (`action.onClicked` only fires for a
 * tab without a popup). `xiaoeShop` knows the 小鹅通 shops on their own domains.
 */
export function popupFor(url: string | undefined, xiaoeShop?: XiaoeShopLookup): string {
  return recognizePage(url, xiaoeShop) ||
    coursePage(url) ||
    xiaoeCoursePage(url, xiaoeShop) ||
    xiaoeCommunityPage(url)
    ? ""
    : POPUP;
}

export async function syncActionPopup(tab: Browser.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  await browser.action.setPopup({ tabId: tab.id, popup: popupFor(tab.url, await shopLookup()) });
}

export async function syncAllActionPopups(): Promise<void> {
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map((tab) => syncActionPopup(tab).catch(() => undefined)));
}

/**
 * Toolbar click, or its shortcut, on a video page. When the page cannot take it (still loading,
 * navigated away), that tab gets the popup back and it opens to explain.
 */
export async function toggleFromToolbar(tab: Browser.tabs.Tab): Promise<void> {
  if (tab.id === undefined) return;
  const answer = await sendToTab<Result<null>>(tab.id, { type: "toggle_panel" });
  if (answer?.ok) return;
  await browser.action.setPopup({ tabId: tab.id, popup: POPUP }).catch(() => undefined);
  try {
    await browser.action.openPopup?.();
  } catch {
    // Older Chrome cannot open it from here; the next click shows the popup.
  }
}
