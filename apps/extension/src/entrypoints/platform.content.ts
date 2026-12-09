import { type Browser, browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";
import {
  recognizePage,
  XIAOE_COMMUNITY_HOST,
  xiaoeCommunityPage,
  xiaoeCoursePage,
} from "../capture/pages";
import { createXiaoeSite, type XiaoeSite } from "../capture/xiaoe";
import { type CommunityIds, listCommunityCourses } from "../capture/xiaoe-community";
import { coursePage, isXuechengHost } from "../capture/xuecheng";
import { ALL_PLATFORM_MATCHES } from "../config";
import { createCourseUi } from "../content/course";
import {
  type CommunityCourseList,
  communityTransport,
  realPace,
  xiaoeCommunitySource,
  xiaoeSource,
  xuechengSource,
} from "../content/course-sources";
import { pageCover } from "../content/cover";
import { createMediaRelay, listenToPage, mediaImport } from "../content/media-relay";
import { createPageUi } from "../content/panel";
import { captureXiaoeLesson, pageShop } from "../content/xiaoe";
import { captureYoutube } from "../content/youtube";
import type { CaptureResponse, ContentRequest } from "../lib/messages";
import { prefsFrom } from "../lib/prefs";

declare global {
  /** Retires the copy of this script already in the page, if it shares this one's globals. */
  var __verbatimRetire: (() => void) | undefined;
}

/** Tells a copy of this script that runs in another JS world (same DOM) to retire. */
const RETIRE_EVENT = "verbatim:retire";

/** A course page's panel, for 学丞 and for 小鹅通; null on every other page. */
function courseUi() {
  if (isXuechengHost(location.hostname)) {
    return createCourseUi({
      name: "学丞",
      identify: (href) => coursePage(href)?.bookId ?? null,
      source: (bookId, ask) =>
        xuechengSource(bookId, {
          lookup: (pageUrl) => ask({ type: "course_lookup", pageUrl }),
          submit: (request) => ask({ type: "course_import", request }),
        }),
      groupAction: "转录整门课",
      wholeAction: null,
    });
  }
  // The 圈子's address may get its `app_id` only after a moment: the panel waits for it.
  if (location.hostname === XIAOE_COMMUNITY_HOST) return communityUi();
  const course = xiaoeCoursePage(location.href, pageShop);
  if (!course) return null;
  // The page's own title is the course's name; the key keeps it, so the panel has it later.
  const title = document.title.trim();
  return createCourseUi({
    name: "小鹅通",
    identify: (href) => {
      const found = xiaoeCoursePage(href, pageShop);
      return found ? JSON.stringify([found.kind, found.courseId, found.appId, title]) : null;
    },
    source: (key, ask) => {
      const [kind, courseId, appId, name] = JSON.parse(key) as [
        "column" | "course",
        string,
        string,
        string,
      ];
      return xiaoeSource(
        { kind, courseId, appId, title: name },
        {
          lookup: (pageUrl) => ask({ type: "course_lookup", pageUrl }),
          submit: (request) => ask({ type: "course_import", request }),
        },
      );
    },
    groupAction: "转录这一章",
    wholeAction: "转录整门课",
  });
}

/**
 * A 小鹅通 圈子's panel: its 课程, read with the 圈子's own requests. One site per 圈子 keeps the
 * requests one at a time and spaced; its course list is read once (for the launcher too) and read
 * again only after it failed.
 */
function communityUi() {
  const keyOf = (href: string) => {
    const found = xiaoeCommunityPage(href);
    return found ? JSON.stringify([found.appId, found.communityId]) : null;
  };
  const kept = new Map<string, { site: XiaoeSite; courses: CommunityCourseList }>();
  const reach = (key: string) => {
    const known = kept.get(key);
    if (known) return known;
    const [appId, communityId] = JSON.parse(key) as [string, string];
    const ids: CommunityIds = { appId, communityId };
    const site = createXiaoeSite(communityTransport(ids), realPace);
    let read: ReturnType<CommunityCourseList> | null = null;
    const courses: CommunityCourseList = (stopped) => {
      read ??= listCommunityCourses(site, ids, stopped).then((answer) => {
        if (answer === "stopped" || !answer.ok) read = null;
        return answer;
      });
      return read;
    };
    const made = { site, courses };
    kept.set(key, made);
    return made;
  };
  return createCourseUi({
    name: "小鹅通",
    identify: keyOf,
    source: (key, ask) => {
      const [appId, communityId] = JSON.parse(key) as [string, string];
      return xiaoeCommunitySource(
        { appId, communityId },
        {
          lookup: (pageUrl) => ask({ type: "course_lookup", pageUrl }),
          submit: (request) => ask({ type: "course_import", request }),
        },
        reach(key),
      );
    },
    groupAction: "转录这一章",
    wholeAction: "转录整门课",
    launcherNote: async (key) => {
      const answer = await reach(key).courses(() => false);
      return answer !== "stopped" && answer.ok && answer.value.courses.length > 0
        ? `${answer.value.courses.length} 门课`
        : null;
    },
  });
}

/**
 * On every supported video site: hands the background what only this page can see (captions,
 * a lesson's audio address) and hosts the launcher and the in-page reading panel — on a course
 * page, the course panel instead.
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
    const relay = host.endsWith("douyin.com") ? createMediaRelay("douyin") : null;
    if (relay) listenToPage(relay);
    // A course page (学丞's, a 小鹅通 专栏 or 课程) gets a panel that hands its lessons over.
    const ui = courseUi() ?? createPageUi(pageShop);

    async function capture(
      message: Extract<ContentRequest, { type: "capture" }>,
    ): Promise<CaptureResponse> {
      const page = recognizePage(location.href, pageShop);
      if (!page) {
        return coursePage(location.href) ||
          xiaoeCoursePage(location.href, pageShop) ||
          xiaoeCommunityPage(location.href)
          ? { ok: false, message: "课节在课程面板里交给 Verbatim。" }
          : { ok: false, message: "这个页面不是支持的视频页面。" };
      }
      if (page.platform === "youtube") return captureYoutube(page, message.youtube);
      const moved = () => recognizePage(location.href, pageShop)?.pageUrl !== page.pageUrl;
      const MOVED = "页面已经换到别的视频了，请在这个视频上再点一次。";
      if (page.platform === "xiaoe") {
        const captured = await captureXiaoeLesson(page);
        return moved() ? { ok: false, message: MOVED } : captured;
      }
      if (page.platform === "douyin" && relay) {
        const outcome = await relay.captureFor(page.videoId, message.fresh === true);
        // The page may have moved to another video while its address was being read.
        if (moved()) return { ok: false, message: MOVED };
        return mediaImport(page, outcome, pageCover());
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
        case "capture_refused": {
          // The server turned down the address this page gave: it is not offered a second time.
          // 小鹅通's addresses are read fresh for every import: nothing to remember.
          const page = recognizePage(location.href, pageShop);
          if (page?.platform === "douyin") relay?.refuse(page.videoId);
          break;
        }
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
