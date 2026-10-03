import { ImportRequest } from "@verbatim/contract";
import { type Browser, browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { syncActionPopup, syncAllActionPopups, toggleFromToolbar } from "../background/action";
import { bridgePair, bridgeStatus, syncBridgeScript } from "../background/bridge";
import { captureTab } from "../background/capture";
import { afterInstall } from "../background/install";
import { readPrefs, writePrefs } from "../background/prefs";
import { broadcast, sendToTab } from "../background/tabs";
import { checkForUpdate, ensureUpdateAlarm, readUpdate, UPDATE_ALARM } from "../background/update";
import { recognizePage } from "../capture/pages";
import { CONNECT_PATH } from "../config";
import { createApi, type Result } from "../lib/api";
import type {
  BackgroundRequest,
  BackgroundResponse,
  Imported,
  PageTarget,
  TabState,
  VideoAction,
} from "../lib/messages";
import { readSettings } from "../lib/settings";

const api = createApi({ fetch: (url, init) => fetch(url, init), readSettings });

/** Imports in flight, by page: a second click joins the first instead of submitting twice. */
const inflight = new Map<string, Promise<Imported>>();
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
  const [settings, update] = await Promise.all([readSettings(), readUpdate()]);
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const page = recognizePage(tab?.url);
  const state: TabState = {
    serverOrigin: settings.serverOrigin,
    paired: settings.token !== "",
    page,
    importing: page !== null && inflight.has(page.pageUrl),
    video: null,
    problem: null,
    problemCode: null,
    newVersion: update.available ? update.latest : null,
  };
  if (!page || !state.paired) return state;
  const found = await api.lookup(page.pageUrl);
  return found.ok
    ? { ...state, video: found.value.video }
    : { ...state, problem: found.message, problemCode: found.code ?? null };
}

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

/** The popup's fallback on a video page: open the panel there and let the popup close. */
async function openPanel(tabId: number): Promise<Result<null>> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!recognizePage(tab?.url)) return { ok: false, message: "这个页面不是支持的视频页面。" };
  const answer = await sendToTab<Result<null>>(tabId, { type: "open_panel" });
  // The page answers again: the toolbar button goes back to toggling its panel.
  if (answer?.ok && tab) await syncActionPopup(tab).catch(() => undefined);
  return answer ?? { ok: false, message: "没法在这个页面上打开 Verbatim：请刷新页面后再试。" };
}

function videoAction(videoId: string, action: VideoAction) {
  return action === "retry" ? api.retryVideo(videoId) : api.regenerateNotes(videoId);
}

/** Opens a Verbatim page (or the options page) in a new tab, next to the tab that asked. */
async function openPage(
  target: PageTarget,
  videoId: string | undefined,
  sender: Browser.runtime.MessageSender,
): Promise<Result<null>> {
  if (target === "options") {
    await browser.runtime.openOptionsPage();
    return { ok: true, value: null };
  }
  const { serverOrigin } = await readSettings();
  const path =
    target === "detail"
      ? videoId
        ? `/videos/${encodeURIComponent(videoId)}`
        : null
      : { settings: "/settings", connect: CONNECT_PATH, library: "/" }[target];
  if (path === null) return { ok: false, message: "不知道要打开哪个视频。" };
  const opener = sender.tab;
  await browser.tabs.create({
    url: `${serverOrigin}${path}`,
    ...(opener?.id !== undefined ? { openerTabId: opener.id, index: opener.index + 1 } : {}),
  });
  return { ok: true, value: null };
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
  /** The platform content script in a tab's top frame; it only ever acts on its own tab. */
  const tabId = topFrame && !page ? sender.tab?.id : undefined;
  const content = tabId !== undefined;
  switch (message.type) {
    case "tab_state":
      return page ? tabState(message.tabId) : undefined;
    case "open_panel":
      return page ? openPanel(message.tabId) : undefined;
    case "verify_connection": {
      if (!page) return undefined;
      const probe = await api.lookup("https://www.bilibili.com/video/BV1xx411c7mD");
      return probe.ok ? { ok: true, value: null } : probe;
    }
    case "update_status":
      return page ? readUpdate() : undefined;
    case "update_check":
      return page ? checkForUpdate() : undefined;
    case "bridge_status":
      return topFrame ? bridgeStatus(sender.url) : { paired: false };
    case "bridge_pair":
      return topFrame ? bridgePair(sender.url, message.token) : { ok: false };
    case "page_state":
      return tabId !== undefined ? tabState(tabId) : undefined;
    case "page_import":
      return tabId !== undefined ? importTab(tabId) : undefined;
    case "video_action":
      return content || page ? videoAction(message.videoId, message.action) : undefined;
    case "open_page":
      return content || page ? openPage(message.target, message.videoId, sender) : undefined;
    case "prefs_get":
      return content || page ? readPrefs() : undefined;
    case "prefs_set":
      return content || page ? writePrefs(message.prefs) : undefined;
    case "panel_video":
      return content ? api.getVideo(message.videoId) : undefined;
    case "panel_transcript":
      return content ? fullTranscript(message.videoId) : undefined;
    case "panel_notes": {
      if (!content) return undefined;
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

  const syncAll = () => {
    void syncBridgeScript().catch(() => undefined);
    void syncAllActionPopups().catch(() => undefined);
    void ensureUpdateAlarm().catch(() => undefined);
    void checkForUpdate().catch(() => undefined);
  };
  browser.runtime.onInstalled.addListener(({ reason }) => {
    syncAll();
    void afterInstall(reason).catch(() => undefined);
  });
  browser.runtime.onStartup.addListener(syncAll);
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === UPDATE_ALARM) void checkForUpdate().catch(() => undefined);
  });
  browser.permissions.onAdded.addListener(() => void syncBridgeScript().catch(() => undefined));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.serverOrigin || changes.token) {
      void syncBridgeScript().catch(() => undefined);
      // Panels showing the previous account's videos close and look the page up again.
      void broadcast({ type: "reset" }).catch(() => undefined);
    }
    // Another server may offer another version.
    if (changes.serverOrigin && changes.serverOrigin.newValue !== changes.serverOrigin.oldValue) {
      void checkForUpdate().catch(() => undefined);
    }
    if (changes.launcher) {
      void readPrefs()
        .then((prefs) => broadcast({ type: "prefs_changed", prefs }))
        .catch(() => undefined);
    }
  });

  browser.tabs.onUpdated.addListener((_tabId, change, tab) => {
    if (change.url !== undefined || change.status !== undefined) {
      void syncActionPopup(tab).catch(() => undefined);
    }
  });
  browser.tabs.onActivated.addListener(({ tabId }) => {
    void browser.tabs
      .get(tabId)
      .then(syncActionPopup)
      .catch(() => undefined);
  });
  browser.action.onClicked.addListener((tab) => void toggleFromToolbar(tab).catch(() => undefined));

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id) return false;
    handle(message as BackgroundRequest, sender).then(sendResponse, () => sendResponse(undefined));
    return true;
  });
});
