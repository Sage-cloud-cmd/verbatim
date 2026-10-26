import { ImportRequest } from "@verbatim/contract";
import {
  isXiaoeAudioAddress,
  isXiaoeReplayPlaylist,
  xiaoeLessonUrl,
  xiaoeLiveUrl,
} from "@verbatim/core";
import { isLessonVideo } from "../capture/xuecheng";

// What a course page's content script may ask the background about and hand over. The page is
// untrusted: whatever it sends is checked against the course its tab shows.

/** The course a tab shows: a 学丞 course page, or a 小鹅通 专栏 / 课程 of shop `appId`. */
export type CourseTab = { site: "xuecheng" } | { site: "xiaoe"; appId: string };

type XiaoeLessonKind = "video" | "live";

/**
 * Which kind of 小鹅通 lesson a stable address names, and of which shop: a video lesson
 * (`xiaoeLessonUrl`) or a live one (`xiaoeLiveUrl`); null for any other address.
 */
function xiaoeLesson(pageUrl: unknown): { kind: XiaoeLessonKind; appId: string } | null {
  if (typeof pageUrl !== "string") return null;
  const match =
    /^https:\/\/([a-z0-9]+)\.h5\.xet\.pomoho\.com\/p\/course\/(video|alive)\/([^/?#]+)$/.exec(
      pageUrl,
    );
  const appId = match?.[1];
  const id = match?.[3];
  if (appId === undefined || id === undefined) return null;
  if (match?.[2] === "video") {
    return xiaoeLessonUrl(appId, id) === pageUrl ? { kind: "video", appId } : null;
  }
  return xiaoeLiveUrl(appId, id) === pageUrl ? { kind: "live", appId } : null;
}

function address(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * A 小鹅通 import whose addresses fit the lesson it names: a video lesson with its MP3 on a host
 * core trusts for it, and nothing else; a live lesson with its replay playlists (`mediaUrl` and
 * every `backupMediaUrls`) on the replay hosts. Never one kind's address for the other kind.
 */
export function xiaoeMediaFits(request: ImportRequest): boolean {
  if (request.kind !== "media") return false;
  const lesson = xiaoeLesson(request.pageUrl);
  if (lesson === null) return false;
  const main = address(request.mediaUrl);
  const backups = (request.backupMediaUrls ?? []).map(address);
  if (main === null || backups.includes(null)) return false;
  if (lesson.kind === "video") return backups.length === 0 && isXiaoeAudioAddress(main);
  return [main, ...backups].every((url) => url !== null && isXiaoeReplayPlaylist(url));
}

/**
 * A lesson address such a tab may ask about: 学丞's lesson MP4, or a lesson of the very 小鹅通
 * shop the tab shows, by its stable address (`xiaoeLessonUrl`, or `xiaoeLiveUrl` for a live one).
 */
export function courseLesson(tab: CourseTab, pageUrl: unknown): pageUrl is string {
  if (tab.site === "xuecheng") return isLessonVideo(pageUrl);
  return xiaoeLesson(pageUrl)?.appId === tab.appId;
}

/**
 * The import such a tab may hand over, or null: 学丞's lesson as a link the server fetches;
 * 小鹅通's as freshly signed addresses that fit the lesson (`xiaoeMediaFits`).
 */
export function courseRequest(tab: CourseTab, request: unknown): ImportRequest | null {
  const parsed = ImportRequest.safeParse(request);
  if (!parsed.success || !courseLesson(tab, parsed.data.pageUrl)) return null;
  const data = parsed.data;
  if (tab.site === "xuecheng") return data.kind === "link" ? data : null;
  return xiaoeMediaFits(data) ? data : null;
}
