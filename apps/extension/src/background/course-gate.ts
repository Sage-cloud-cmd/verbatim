import { ImportRequest, SeriesInput } from "@verbatim/contract";
import {
  isXiaoeAudioAddress,
  isXiaoeReplayPlaylist,
  xiaoeLessonUrl,
  xiaoeLiveUrl,
} from "@verbatim/core";
import { type XiaoeShopLookup, xiaoeCommunityPage, xiaoeCoursePage } from "../capture/pages";
import { coursePage, isLessonVideo } from "../capture/xuecheng";

// What a course page's content script may ask the background about and hand over. The page is
// untrusted: whatever it sends is checked against the course its tab shows.

/**
 * The course a tab shows: a 学丞 book, or a 小鹅通 专栏 / 课程 `courseId` of shop `appId`; `courseUrl`
 * is the course page's own address, without query (学丞's keeps the two that name the book). A
 * 小鹅通 圈子 (`community`) of shop `appId` holds several courses: its `courseUrl` is the 圈子's
 * address, with the shop that names it.
 */
export type CourseTab =
  | { site: "xuecheng"; bookId: string; courseUrl: string }
  | { site: "xiaoe"; appId: string; courseId: string; courseUrl: string }
  | { site: "community"; appId: string; communityId: string; courseUrl: string };

/** The course a tab's address shows (`shops`: the 小鹅通 shops on their own domains); null off one. */
export function courseTabOf(tabUrl: string | undefined, shops?: XiaoeShopLookup): CourseTab | null {
  const book = coursePage(tabUrl);
  if (book !== null) {
    const query = new URLSearchParams({ id: book.bookId, type: "2" });
    return {
      site: "xuecheng",
      bookId: book.bookId,
      courseUrl: `https://ixuecheng.cn/detail?${query}`,
    };
  }
  const community = xiaoeCommunityPage(tabUrl);
  if (community !== null) {
    const { appId, communityId } = community;
    const query = new URLSearchParams({ app_id: appId });
    return {
      site: "community",
      appId,
      communityId,
      courseUrl: `https://quanzi.xiaoe-tech.com/${communityId}/feed_list?${query}`,
    };
  }
  const course = xiaoeCoursePage(tabUrl, shops);
  if (course === null || tabUrl === undefined) return null;
  return {
    site: "xiaoe",
    appId: course.appId,
    courseId: course.courseId,
    courseUrl: `https://${course.host}${new URL(tabUrl).pathname}`,
  };
}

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
 * A 圈子 reaches no live lesson's replay: only its shop's video lessons.
 */
export function courseLesson(tab: CourseTab, pageUrl: unknown): pageUrl is string {
  if (tab.site === "xuecheng") return isLessonVideo(pageUrl);
  const lesson = xiaoeLesson(pageUrl);
  if (tab.site === "community" && lesson?.kind !== "video") return false;
  return lesson?.appId === tab.appId;
}

/** A 小鹅通 课程 of the shop, as a 圈子 lesson's course key names it. */
const COMMUNITY_SERIES = /^xiaoe:([a-z0-9]+):course_[0-9A-Za-z_-]{6,80}$/;

/**
 * The course a lesson says it comes from, if it is the tab's own: a 小鹅通 key must name this shop
 * and this course, a 学丞 key this book (the sub-course is the page's to say). The address is set
 * from the tab, whatever the page sent. Null for anything else, and for a place past the total.
 */
export function courseSeries(tab: CourseTab, value: unknown): SeriesInput | null {
  const parsed = SeriesInput.safeParse(value);
  if (!parsed.success) return null;
  const { key, title, index, total } = parsed.data;
  if (total !== undefined && index > total) return null;
  const fits =
    tab.site === "xiaoe"
      ? key === `xiaoe:${tab.appId}:${tab.courseId}`
      : tab.site === "community"
        ? COMMUNITY_SERIES.exec(key)?.[1] === tab.appId
        : key.startsWith(`xuecheng:${tab.bookId}:`);
  if (!fits) return null;
  return { key, title, index, ...(total === undefined ? {} : { total }), url: tab.courseUrl };
}

/**
 * The import such a tab may hand over, or null: 学丞's lesson as a link the server fetches;
 * 小鹅通's as freshly signed addresses that fit the lesson (`xiaoeMediaFits`). A `series` that is
 * not this tab's course (`courseSeries`) is dropped and the lesson goes without one: the lesson
 * itself was checked, only its grouping is in doubt.
 */
export function courseRequest(tab: CourseTab, request: unknown): ImportRequest | null {
  if (!request || typeof request !== "object") return null;
  const { series, ...rest } = request as Record<string, unknown>;
  const parsed = ImportRequest.safeParse(rest);
  if (!parsed.success || !courseLesson(tab, parsed.data.pageUrl)) return null;
  const data = parsed.data;
  const fits =
    tab.site === "xuecheng" ? data.kind === "link" : xiaoeMediaFits(data) && data.kind === "media";
  if (!fits || data.kind === "subtitles") return null;
  const place = series === undefined ? null : courseSeries(tab, series);
  return place === null ? data : { ...data, series: place };
}
