import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import { recognizePage } from "../capture/pages";
import { ALL_PLATFORM_MATCHES } from "../config";
import { pageCover } from "../content/cover";
import { createMediaRelay } from "../content/media-relay";
import { createPanel } from "../content/panel";
import { captureYoutube } from "../content/youtube";
import type { CaptureResponse, ContentRequest } from "../lib/messages";

declare global {
  // Set once per page: the background may inject this script again into a tab that had it.
  var __verbatimPlatform: boolean | undefined;
}

/**
 * On every supported video site: hands the background what only this page can see (captions,
 * the audio address the page loaded) and hosts the in-page reading panel.
 */
export default defineContentScript({
  matches: ALL_PLATFORM_MATCHES,
  runAt: "document_idle",
  main() {
    if (globalThis.__verbatimPlatform) return;
    globalThis.__verbatimPlatform = true;

    const host = location.hostname;
    const relay = host.endsWith("douyin.com")
      ? createMediaRelay("douyin")
      : host.endsWith(".xet.pomoho.com")
        ? createMediaRelay("xiaoe")
        : null;
    const panel = createPanel();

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

    browser.runtime.onMessage.addListener((raw, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id) return false;
      const message = raw as ContentRequest;
      if (message.type === "capture") {
        capture(message).then(sendResponse, () =>
          sendResponse({ ok: false, message: "读取页面时出错了，请刷新页面后再试。" }),
        );
        return true;
      }
      if (message.type === "show_panel") {
        panel.open(message.videoId, message.pageUrl, message.detailUrl);
        sendResponse({ ok: true, value: null });
        return false;
      }
      if (message.type === "reset") panel.close();
      return false;
    });
  },
});
