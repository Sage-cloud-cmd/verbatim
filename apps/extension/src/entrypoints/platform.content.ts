import { type Browser, browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import { recognizePage } from "../capture/pages";
import { ALL_PLATFORM_MATCHES } from "../config";
import { pageCover } from "../content/cover";
import { createMediaRelay } from "../content/media-relay";
import { createPageUi } from "../content/panel";
import { captureYoutube } from "../content/youtube";
import type { CaptureResponse, ContentRequest } from "../lib/messages";
import { prefsFrom } from "../lib/prefs";

declare global {
  /** Retires the copy of this script already in the page, if it shares this one's globals. */
  var __verbatimRetire: (() => void) | undefined;
}

/** Tells a copy of this script that runs in another JS world (same DOM) to retire. */
const RETIRE_EVENT = "verbatim:retire";

/**
 * On every supported video site: hands the background what only this page can see (captions,
 * the audio address the page loaded) and hosts the launcher and the in-page reading panel.
 */
export default defineContentScript({
  matches: ALL_PLATFORM_MATCHES,
  runAt: "document_idle",
  main() {
    // The background injects this script again when a page does not answer — typically after the
    // extension was reloaded, which orphans the copy already there. The newest copy takes over;
    // whether Chrome gives it the old copy's globals or a fresh world, the old one steps down.
    globalThis.__verbatimRetire?.();
    document.dispatchEvent(new CustomEvent(RETIRE_EVENT));

    const host = location.hostname;
    const relay = host.endsWith("douyin.com")
      ? createMediaRelay("douyin")
      : host.endsWith(".xet.pomoho.com")
        ? createMediaRelay("xiaoe")
        : null;
    const ui = createPageUi();

    async function capture(
      message: Extract<ContentRequest, { type: "capture" }>,
    ): Promise<CaptureResponse> {
      const page = recognizePage(location.href);
      if (!page) return { ok: false, message: "这个页面不是支持的视频页面。" };
      if (page.platform === "youtube") return captureYoutube(page, message.youtube);
      if ((page.platform === "douyin" || page.platform === "xiaoe") && relay) {
        const found = await relay(page.videoId);
        if (!found) {
          return {
            ok: false,
            message: "没有从页面读到音频地址：请刷新这个页面，等视频开始播放后再点一次。",
          };
        }
        const cover = pageCover();
        return {
          ok: true,
          value: {
            kind: "media",
            pageUrl: page.pageUrl,
            title: found.title,
            ...(found.durationMs === undefined ? {} : { durationMs: found.durationMs }),
            mediaUrl: found.mediaUrl,
            ...(cover === undefined ? {} : { coverUrl: cover }),
          },
        };
      }
      return { ok: false, message: "这个页面由扩展后台读取。" };
    }

    const onMessage = (
      raw: unknown,
      sender: Browser.runtime.MessageSender,
      sendResponse: (answer: unknown) => void,
    ): boolean => {
      if (sender.id !== browser.runtime.id) return false;
      const message = raw as ContentRequest;
      if (message.type === "capture") {
        capture(message).then(sendResponse, () =>
          sendResponse({ ok: false, message: "读取页面时出错了，请刷新页面后再试。" }),
        );
        return true;
      }
      switch (message.type) {
        case "toggle_panel":
          sendResponse(ui.toggle());
          break;
        case "open_panel":
          sendResponse(ui.open());
          break;
        case "prefs_changed":
          ui.applyPrefs(prefsFrom(message.prefs));
          break;
        case "url_changed":
          ui.navigated();
          break;
        case "import_stage":
          ui.importStage(message.pageUrl, message.progress);
          break;
        case "reset":
          ui.reset();
          break;
      }
      return false;
    };
    browser.runtime.onMessage.addListener(onMessage);

    function retire(): void {
      document.removeEventListener(RETIRE_EVENT, retire);
      if (globalThis.__verbatimRetire === retire) globalThis.__verbatimRetire = undefined;
      ui.destroy();
      try {
        browser.runtime.onMessage.removeListener(onMessage);
      } catch {
        // Orphaned: the extension already dropped this listener.
      }
    }
    globalThis.__verbatimRetire = retire;
    document.addEventListener(RETIRE_EVENT, retire);
  },
});
