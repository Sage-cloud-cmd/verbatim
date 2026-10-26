import { ImportRequest } from "@verbatim/contract";
import { isXiaoeAudioAddress, xiaoeLessonUrl } from "@verbatim/core";
import { isLessonVideo } from "../capture/xuecheng";

// What a course page's content script may ask the background about and hand over. The page is
// untrusted: whatever it sends is checked against the course its tab shows.

/** The course a tab shows: a 学丞 course page, or a 小鹅通 专栏 / 课程 of shop `appId`. */
export type CourseTab = { site: "xuecheng" } | { site: "xiaoe"; appId: string };

/**
 * A lesson address such a tab may ask about: 学丞's lesson MP4, or a lesson of the very 小鹅通
 * shop the tab shows, by its stable address (`xiaoeLessonUrl`).
 */
export function courseLesson(tab: CourseTab, pageUrl: unknown): pageUrl is string {
  if (tab.site === "xuecheng") return isLessonVideo(pageUrl);
  if (typeof pageUrl !== "string") return false;
  const id = /^https:\/\/[^/]+\/p\/course\/video\/(v_[0-9A-Za-z_-]+)$/.exec(pageUrl)?.[1];
  return id !== undefined && xiaoeLessonUrl(tab.appId, id) === pageUrl;
}

/**
 * The import such a tab may hand over, or null: 学丞's lesson as a link the server fetches;
 * 小鹅通's as the lesson's freshly signed MP3, on a host core trusts for it.
 */
export function courseRequest(tab: CourseTab, request: unknown): ImportRequest | null {
  const parsed = ImportRequest.safeParse(request);
  if (!parsed.success || !courseLesson(tab, parsed.data.pageUrl)) return null;
  const data = parsed.data;
  if (tab.site === "xuecheng") return data.kind === "link" ? data : null;
  return data.kind === "media" && isXiaoeAudioAddress(new URL(data.mediaUrl)) ? data : null;
}
