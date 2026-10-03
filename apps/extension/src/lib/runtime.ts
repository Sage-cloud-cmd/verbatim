import { browser } from "wxt/browser";
import type { BackgroundRequest, BackgroundResponse } from "./messages";

/**
 * Typed `runtime.sendMessage` to the background worker. Async, so that an orphaned script, whose
 * `sendMessage` throws on the spot, gets a rejected promise like every other failure.
 */
export async function ask<M extends BackgroundRequest>(
  message: M,
): Promise<BackgroundResponse[M["type"]]> {
  return (await browser.runtime.sendMessage(message)) as BackgroundResponse[M["type"]];
}

/**
 * False in a content script orphaned by an extension reload or update: it stays in the page, but
 * can no longer reach the extension.
 */
export function extensionAlive(): boolean {
  try {
    return browser.runtime?.id !== undefined;
  } catch {
    return false;
  }
}

/** Whether `error` (from `ask`) means this script is orphaned rather than a failed request. */
export function contextLost(error: unknown): boolean {
  return !extensionAlive() || /context invalidated/i.test(String(error));
}
