import { LibraryCategory } from "@verbatim/contract";
import { type Browser, browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { syncActionPopup, syncAllActionPopups, toggleFromToolbar } from "../background/action";
import { api } from "../background/api";
import { bridgePair, bridgeStatus, syncBridgeScript } from "../background/bridge";
import { bilibiliPartCount, captureTab } from "../background/capture";
import { type CourseTab, courseLesson, courseRequest } from "../background/course-gate";
import { runImport } from "../background/import";
import { afterInstall } from "../background/install";
import { bilibiliPartsPage, jumpLanded, jumpMark } from "../background/parts-gate";
import { readPrefs, writePrefs } from "../background/prefs";
import { broadcast, sendToTab, tellTab } from "../background/tabs";
import { checkForUpdate, ensureUpdateAlarm, readUpdate, UPDATE_ALARM } from "../background/update";
import { enableXiaoeSite, xiaoeSiteOf } from "../background/xiaoe-enable";
import { shopLookup, syncShopScripts } from "../background/xiaoe-shops";
import { recognizePage, unsupportedPage, xiaoeCoursePage } from "../capture/pages";
import { coursePage } from "../capture/xuecheng";
import { CONNECT_PATH } from "../config";
import type { Result } from "../lib/api";
import type {
  BackgroundRequest,
  BackgroundResponse,
  Imported,
  ImportProgress,
  PageTarget,
  TabState,
  VideoAction,
} from "../lib/messages";
import { readSettings } from "../lib/settings";

/** Imports in flight, by page: a second click joins the first instead of submitting twice. */
const inflight = new Map<string, { job: Promise<Imported>; progress: ImportProgress }>();
let keepAlive: ReturnType<typeof setInterval> | undefined;

/** Where a tab's one-time 「open the panel after this jump」 note is kept (`bilibili_jump`). */
const jumpKey = (tabId: number) => `partsJump:${tabId}`;

/** Takes the tab's jump note, if any: whether the page now on the tab is the one it was for. */
async function landed(tabId: number, url: string | undefined): Promise<{ open: boolean }> {
  const key = jumpKey(tabId);
  const stored = await browser.storage.session.get(key).catch(() => ({}));
  const mark = (stored as Record<string, unknown>)[key];
  if (mark === undefined) return { open: false };
  await browser.storage.session.remove(key).catch(() => undefined);
  return { open: jumpLanded(mark, recognizePage(url), Date.now()) };
}

/** Reads on their way to the server that the page may still drop, by tab and request. */
const droppable = new Map<string, AbortController>();

/**
 * A media import may hold its request open while the server downloads the audio. Chrome stops an
 * idle service worker after 30 seconds; an extension API call every 20 seconds keeps it running
 * until the answer arrives.
 */
function trackInflight(): void {
  if (inflight.size > 0 && keepAlive === undefined) {
    keepAlive = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  } else if (inflight.size === 0 && keepAlive !== undefined) {
    clearInterval(keepAlive);
    keepAlive = undefined;
  }
}

/**
 * What the extension knows of a tab's page. `popup`: asked by the popup, which may read the tab
 * (the toolbar click granted `activeTab`) to tell a 小鹅通 shop on its own domain.
 */
async function tabState(tabId: number, signal?: AbortSignal, popup = false): Promise<TabState> {
  const [settings, update] = await Promise.all([readSettings(), readUpdate()]);
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const shops = await shopLookup();
  const page = recognizePage(tab?.url, shops);
  const state: TabState = {
    serverOrigin: settings.serverOrigin,
    paired: settings.token !== "",
    page,
    unsupported: unsupportedPage(tab?.url, shops),
    importing: (page && inflight.get(page.pageUrl)?.progress) ?? null,
    video: null,
    problem: null,
    problemCode: null,
    problemTransient: null,
    newVersion: update.available ? update.latest : null,
  };
  if (popup && !page && !state.unsupported) state.xiaoeSite = await xiaoeSiteOf(tab);
  if (!page || !state.paired) return state;
  const found = await api.lookup(page.pageUrl, signal);
  return found.ok
    ? { ...state, video: found.value.video }
    : {
        ...state,
        problem: found.message,
        problemCode: found.code ?? null,
        problemTransient: found.transient ?? null,
      };
}

async function importTab(tabId: number, fresh: boolean): Promise<Imported> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const page = recognizePage(tab?.url, await shopLookup());
  if (!page) return { ok: false, message: "这个页面不是支持的视频页面。" };
  const running = inflight.get(page.pageUrl);
  if (running) return running.job;
  const progress: ImportProgress = { stage: "reading", startedAt: Date.now() };
  const job = runImport(page, fresh, {
    capture: (again) => captureTab(tabId, page, again),
    submit: (request) => api.createImport(request),
    refused: () => tellTab(tabId, { type: "capture_refused" }),
    stage: (stage) => {
      progress.stage = stage;
      // The panel says what is going on; a tab that has moved on ignores it.
      tellTab(tabId, { type: "import_stage", pageUrl: page.pageUrl, progress: { ...progress } });
    },
  });
  inflight.set(page.pageUrl, { job, progress });
  trackInflight();
  try {
    return await job;
  } finally {
    inflight.delete(page.pageUrl);
    trackInflight();
  }
}

/** The import already under way for the tab's page; null when there is none. Never starts one. */
async function joinImport(tabId: number): Promise<Imported | null> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const page = recognizePage(tab?.url, await shopLookup());
  return (page && inflight.get(page.pageUrl)?.job) ?? null;
}

/** The popup's fallback on a video page: open the panel there and let the popup close. */
async function openPanel(tabId: number): Promise<Result<null>> {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const shops = await shopLookup();
  if (!recognizePage(tab?.url, shops) && !xiaoeCoursePage(tab?.url, shops)) {
    return { ok: false, message: "这个页面不是支持的视频页面。" };
  }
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
  category: unknown,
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
  // The library opened on one category, as its own URL keeps it (`?category=#四级单词`).
  const shown = target === "library" ? LibraryCategory.safeParse(category) : null;
  const query = shown?.success ? `?${new URLSearchParams({ category: shown.data })}` : "";
  const opener = sender.tab;
  await browser.tabs.create({
    url: `${serverOrigin}${path}${query}`,
    ...(opener?.id !== undefined ? { openerTabId: opener.id, index: opener.index + 1 } : {}),
  });
  return { ok: true, value: null };
}

/**
 * Which course a content script asking about lessons speaks for, from its tab's address: a 学丞
 * course page, or a 小鹅通 专栏 or 课程 (`appId`: the shop). Null for any other tab.
 */
async function courseTab(
  tabId: number | undefined,
  sender: Browser.runtime.MessageSender,
): Promise<CourseTab | null> {
  if (tabId === undefined) return null;
  const url = sender.tab?.url;
  if (coursePage(url) !== null) return { site: "xuecheng" };
  const xiaoe = xiaoeCoursePage(url, await shopLookup());
  return xiaoe ? { site: "xiaoe", appId: xiaoe.appId } : null;
}

/** Hands a lesson over, if it is one the tab may hand over (`courseRequest`). */
async function courseImport(
  tab: CourseTab,
  request: unknown,
): Promise<BackgroundResponse["course_import"]> {
  const fits = courseRequest(tab, request);
  if (!fits) {
    return { ok: false, message: "从课程页读到的内容不完整，没法提交。请刷新页面后再试。" };
  }
  const created = await api.createImport(fits);
  return created.ok
    ? { ok: true, value: { video: created.value.video, reused: created.value.reused } }
    : created;
}

function fromExtensionPage(sender: Browser.runtime.MessageSender): boolean {
  try {
    return sender.url !== undefined && new URL(sender.url).origin === self.location.origin;
  } catch {
    return false;
  }
}

/**
 * Runs a read the page may drop before it is answered (it moved on to another video): `cancel`
 * with the same id aborts the request to the server.
 */
async function droppableRead<T>(
  tabId: number,
  requestId: string | undefined,
  read: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  if (typeof requestId !== "string" || requestId.length > 64) return read(undefined);
  const key = `${tabId}:${requestId}`;
  const controller = new AbortController();
  droppable.set(key, controller);
  try {
    return await read(controller.signal);
  } finally {
    droppable.delete(key);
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
      return page ? tabState(message.tabId, undefined, true) : undefined;
    case "xiaoe_enable":
      return page ? enableXiaoeSite(message.tabId) : undefined;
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
      return tabId !== undefined
        ? droppableRead(tabId, message.requestId, (signal) => tabState(tabId, signal))
        : undefined;
    case "page_import":
      return tabId !== undefined ? importTab(tabId, message.fresh === true) : undefined;
    case "import_join":
      return tabId !== undefined ? joinImport(tabId) : undefined;
    case "cancel": {
      if (tabId === undefined || !Array.isArray(message.requestIds)) return undefined;
      // A tab drops only its own requests.
      for (const id of message.requestIds.slice(0, 50)) droppable.get(`${tabId}:${id}`)?.abort();
      return null;
    }
    case "video_action":
      return content || page ? videoAction(message.videoId, message.action) : undefined;
    case "open_page":
      return content || page
        ? openPage(message.target, message.videoId, message.category, sender)
        : undefined;
    case "prefs_get":
      return content || page ? readPrefs() : undefined;
    case "prefs_set":
      return content || page ? writePrefs(message.prefs) : undefined;
    case "panel_video":
      return tabId !== undefined
        ? droppableRead(tabId, message.requestId, (signal) => api.getVideo(message.videoId, signal))
        : undefined;
    case "panel_transcript": {
      if (tabId === undefined) return undefined;
      const revision = Number.isSafeInteger(message.revision) ? message.revision : null;
      return droppableRead(tabId, message.requestId, (signal) =>
        api.readTranscript(message.videoId, revision, signal),
      );
    }
    case "panel_so_far": {
      if (tabId === undefined) return undefined;
      const after = Number.isSafeInteger(message.after) && message.after >= 0 ? message.after : 0;
      return droppableRead(tabId, message.requestId, (signal) =>
        api.getTextSoFar(message.videoId, after, signal),
      );
    }
    case "panel_notes": {
      if (tabId === undefined) return undefined;
      const notes = await droppableRead(tabId, message.requestId, (signal) =>
        api.getNotes(message.videoId, signal),
      );
      if (notes.ok) return notes;
      // No notes yet is an ordinary state for the panel, not an error.
      return notes.code === "not_found" ? { ok: true, value: null } : notes;
    }
    case "course_lookup": {
      const tab = await courseTab(tabId, sender);
      if (!tab || !courseLesson(tab, message.pageUrl)) return undefined;
      const found = await api.lookup(message.pageUrl);
      return found.ok ? { ok: true, value: found.value.video } : found;
    }
    case "course_import": {
      const tab = await courseTab(tabId, sender);
      if (!tab) return undefined;
      return courseImport(tab, message.request);
    }
    case "bilibili_part_count": {
      const video =
        tabId !== undefined ? bilibiliPartsPage(sender.tab?.url, message.pageUrl) : null;
      if (tabId === undefined || !video) return undefined;
      return { parts: await bilibiliPartCount(tabId, video) };
    }
    case "bilibili_parts": {
      const video =
        tabId !== undefined ? bilibiliPartsPage(sender.tab?.url, message.pageUrl) : null;
      if (tabId === undefined || !video) return undefined;
      return droppableRead(tabId, message.requestId, (signal) =>
        api.listBilibiliParts(video.pageUrl, signal),
      );
    }
    case "bilibili_jump": {
      const video =
        tabId !== undefined ? bilibiliPartsPage(sender.tab?.url, message.pageUrl) : null;
      if (tabId === undefined || !video) return undefined;
      await browser.storage.session
        .set({ [jumpKey(tabId)]: jumpMark(video, Date.now()) })
        .catch(() => undefined);
      return null;
    }
    case "bilibili_landed":
      return tabId !== undefined ? landed(tabId, sender.tab?.url) : undefined;
    case "bilibili_parts_import": {
      const video =
        tabId !== undefined ? bilibiliPartsPage(sender.tab?.url, message.pageUrl) : null;
      if (tabId === undefined) return undefined;
      return video
        ? api.importBilibiliParts(video.pageUrl)
        : { ok: false, message: "这个页面不是 B 站视频，请刷新页面后再试。" };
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
    void syncShopScripts()
      .then(syncAllActionPopups)
      .catch(() => undefined);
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
  // A 小鹅通 site whose permission the person took back is forgotten, and its script stops.
  browser.permissions.onRemoved.addListener(() => void syncShopScripts().catch(() => undefined));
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

  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.url !== undefined || change.status !== undefined) {
      void syncActionPopup(tab).catch(() => undefined);
    }
    // A single-page site moved to another video: its panel follows at once instead of noticing on
    // its own a second later. The page reads its address itself; this only says "look now".
    if (change.url !== undefined) tellTab(tabId, { type: "url_changed" });
  });
  browser.tabs.onRemoved.addListener(
    (tabId) => void browser.storage.session.remove(jumpKey(tabId)).catch(() => undefined),
  );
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
