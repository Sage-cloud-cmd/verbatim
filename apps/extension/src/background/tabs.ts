import { browser } from "wxt/browser";
import { ALL_PLATFORM_MATCHES, PLATFORM_SCRIPT } from "../config";
import type { ContentRequest } from "../lib/messages";
import { shopPatterns } from "./xiaoe-shops";

/**
 * Sends to the platform content script in a tab. A tab opened before the extension was installed
 * or reloaded has none yet, so it is injected once and the message sent again. Null when the tab
 * cannot be reached at all.
 */
export async function sendToTab<T>(tabId: number, message: ContentRequest): Promise<T | null> {
  try {
    return (await browser.tabs.sendMessage(tabId, message)) as T;
  } catch {
    try {
      await browser.scripting.executeScript({
        target: { tabId },
        // WXT types script paths from files it generates at build time (`.wxt/`); typecheck
        // does not depend on a build, so the known output path is passed untyped.
        files: [PLATFORM_SCRIPT] as never[],
      });
      return (await browser.tabs.sendMessage(tabId, message)) as T;
    } catch {
      return null;
    }
  }
}

/**
 * A notice to the content script in one tab, if it runs one: nothing is injected and nothing is
 * awaited.
 */
export function tellTab(tabId: number, message: ContentRequest): void {
  void browser.tabs.sendMessage(tabId, message).catch(() => undefined);
}

/**
 * Tells every video-site tab that already runs the content script — the 小鹅通 shops on their own
 * domains that the person turned on included. Tabs without one are left alone: they read the
 * current state when the script first starts.
 */
export async function broadcast(message: ContentRequest): Promise<void> {
  const tabs = await browser.tabs.query({
    url: [...ALL_PLATFORM_MATCHES, ...(await shopPatterns())],
  });
  await Promise.all(
    tabs.map((tab) =>
      tab.id === undefined
        ? undefined
        : browser.tabs.sendMessage(tab.id, message).catch(() => undefined),
    ),
  );
}
