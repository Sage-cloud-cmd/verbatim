import { ImportRequest, type VideoSummary } from "@verbatim/contract";
import { type Browser, browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { bridgePair, bridgeStatus, syncBridgeScript } from "../background/bridge";
import { captureTab } from "../background/capture";
import { resetPanels, sendToTab } from "../background/tabs";
import { recognizePage } from "../capture/pages";
import { createApi, type Result } from "../lib/api";
import type { BackgroundRequest, BackgroundResponse, TabState } from "../lib/messages";
import { readSettings } from "../lib/settings";

const api = createApi({ fetch: (url, init) => fetch(url, init), readSettings });

/** Imports in flight, by page: a second click joins the first instead of submitting twice. */
const inflight = new Map<string, Promise<Result<{ video: VideoSummary; reused: boolean }>>>();
let keepAlive: ReturnType<typeof setInterval> | undefined;

/**
 * A media import holds its request open while the server downloads the audio. Chrome stops an idle
 * service worker after 30 seconds; an extension API call every 20 seconds keeps it running until
 * the answer arrives.
 */
function trackInflight(): void {
  if (inflight.size > 0 && keepAlive === undefined) {
    keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  } else if (inflight.size === 0 && keepAlive !== undefined) {
    clearInterval(keepAlive);
    keepAlive = undefined;
  }
}

async function tabState(tabId: number): Promise<TabState> {
  const settings = await readSettings();
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const page = recognizePage(tab?.url);
  const state: TabState = {
    serverOrigin: settings.serverOrigin,
    paired: settings.token !== "",
    page,
    importing: page !== null && inflight.has(page.pageUrl),
    video: null,
    problem: null,
  };
  if (!page || !state.paired) return state;
  const found = await api.lookup(page.pageUrl);
  return found.ok ? { ...state, video: found.value.video } : { ...state, problem: found.message };
}

type Imported = Result<{ video: VideoSummary; reused: boolean }>;

async function importTab(tabId: number): Promise<Imported> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const page = recognizePage(tab?.url);
  if (!page) return { ok: false, message: "这个页面不是支持的视频页面。" };
  const running = inflight.get(page.pageUrl);
  if (running) return running;
  const job = (async (): Promise<Imported> => {
    const captured = await captureTab(tabId, page);
    if (!captured.ok) return captured;
    const request = ImportRequest.safeParse(captured.value);
    if (!request.success || request.data.pageUrl !== page.pageUrl) {
      return { ok: false, message: "从页面读到的内容不完整，没法提交。请刷新页面后再试。" };
    }
    return api.createImport(request.data);
  })();
  inflight.set(page.pageUrl, job);
  trackInflight();
  try {
    return await job;
  } finally {
    inflight.delete(page.pageUrl);
    trackInflight();
  }
}

async function openPanel(tabId: number, videoId: string): Promise<Result<null>> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const page = recognizePage(tab?.url);
  if (!page) return { ok: false, message: "这个页面不是支持的视频页面。" };
  const { serverOrigin } = await readSettings();
  const answer = await sendToTab<Result<null>>(tabId, {
    type: "show_panel",
    videoId,
    pageUrl: page.pageUrl,
    detailUrl: `${serverOrigin}/videos/${encodeURIComponent(videoId)}`,
  });
  return answer ?? { ok: false, message: "没法在这个页面上打开面板：请刷新页面后再试。" };
}

/** Everything a transcript has, page by page; capped like an import. */
async function fullTranscript(videoId: string): Promise<BackgroundResponse["panel_transcript"]> {
  const segments = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const result = await api.getTranscript(videoId, cursor);
    if (!result.ok) return result;
    segments.push(...result.value.segments);
    if (!result.value.nextCursor || result.value.nextCursor === cursor) break;
    cursor = result.value.nextCursor;
  }
  return { ok: true, value: segments };
}

function fromExtensionPage(sender: Browser.runtime.MessageSender): boolean {
  try {
    return sender.url !== undefined && new URL(sender.url).origin === self.location.origin;
  } catch {
    return false;
  }
}

async function handle(
  message: BackgroundRequest,
  sender: Browser.runtime.MessageSender,
): Promise<BackgroundResponse[BackgroundRequest["type"]] | undefined> {
  const page = fromExtensionPage(sender);
  const topFrame = sender.tab !== undefined && sender.frameId === 0;
  switch (message.type) {
    case "tab_state":
      return page ? tabState(message.tabId) : undefined;
    case "import_tab":
      return page ? importTab(message.tabId) : undefined;
    case "open_panel":
      return page ? openPanel(message.tabId, message.videoId) : undefined;
    case "verify_connection": {
      if (!page) return undefined;
      const probe = await api.lookup("https://www.bilibili.com/video/BV1xx411c7mD");
      return probe.ok ? { ok: true, value: null } : probe;
    }
    case "bridge_status":
      return topFrame ? bridgeStatus(sender.url) : { paired: false };
    case "bridge_pair":
      return topFrame ? bridgePair(sender.url, message.token) : { ok: false };
    case "panel_video":
      return api.getVideo(message.videoId);
    case "panel_transcript":
      return fullTranscript(message.videoId);
    case "panel_notes": {
      const notes = await api.getNotes(message.videoId);
      if (notes.ok) return notes;
      // No notes yet is an ordinary state for the panel, not an error.
      return notes.code === "not_found" ? { ok: true, value: null } : notes;
    }
  }
}

export default defineBackground(() => {
  // Content scripts run beside untrusted pages; they never need to read the token.
  void browser.storage.local
    .setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => undefined);

  browser.runtime.onInstalled.addListener(() => void syncBridgeScript().catch(() => undefined));
  browser.runtime.onStartup.addListener(() => void syncBridgeScript().catch(() => undefined));
  browser.permissions.onAdded.addListener(() => void syncBridgeScript().catch(() => undefined));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(changes.serverOrigin || changes.token)) return;
    void syncBridgeScript().catch(() => undefined);
    void resetPanels().catch(() => undefined);
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id) return false;
    handle(message as BackgroundRequest, sender).then(sendResponse, () => sendResponse(undefined));
    return true;
  });
});
