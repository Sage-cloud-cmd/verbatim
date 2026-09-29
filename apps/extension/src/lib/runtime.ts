import { browser } from "wxt/browser";
import type { BackgroundRequest, BackgroundResponse } from "./messages";

/** Typed `runtime.sendMessage` to the background worker. */
export function ask<M extends BackgroundRequest>(
  message: M,
): Promise<BackgroundResponse[M["type"]]> {
  return browser.runtime.sendMessage(message) as Promise<BackgroundResponse[M["type"]]>;
}
