import { XIAOE_APP_ID } from "@verbatim/core";
import { XIAOE_COMMUNITY_HOST, XIAOE_COMMUNITY_ID } from "./pages";
import {
  COURSE_CATALOG,
  LESSON_DETAIL,
  lessonMedia,
  listXiaoeLessons,
  type XiaoeCatalog,
  type XiaoeSite,
} from "./xiaoe";
import type { SiteAnswer } from "./xuecheng";

// A 小鹅通 圈子 (`quanzi.xiaoe-tech.com/<c_…>/…?app_id=<shop>`) holds some of its shop's 课程. Its
// page lists them with its own request, and reads a course's catalogue and a lesson's details
// through the shop's very requests behind a prefix (`/xe.community.community<shop path>`), as JSON
// (`{"bizData": {…}}`) with the shop named in the headers. The answers are the shop's own, so
// `listXiaoeLessons` and `lessonMedia` read them unchanged; only the requests are mapped here.
//
// Only 课程 (`course_…`) are taken. A live lesson's replay is read on the shop's own live page,
// which the 圈子 does not reach: such lessons are left to the shop.

export const COMMUNITY_ORIGIN = `https://${XIAOE_COMMUNITY_HOST}`;
/** The 圈子's course list, a GET. */
export const COMMUNITY_COURSES = "/xe.community.course/pc/list";
/** In front of each shop request the 圈子 makes. */
export const COMMUNITY_PREFIX = "/xe.community.community";
/** The catalogue as the 圈子 asks for it: the shop's, without `_go`. */
export const COMMUNITY_CATALOG =
  "/xe.course.business.avoidlogin.e_course.resource_catalog_list.get/1.0.0";
/** What the 圈子's page asks for per page of courses. */
export const COMMUNITY_PAGE_SIZE = 6;
const MAX_COURSE_PAGES = 20;

/** Why a live lesson in a 圈子 is passed over. */
export const LIVE_ELSEWHERE = "直播回放请到店铺的直播页转";

export type CommunityIds = { appId: string; communityId: string };

/** One request as the 圈子's page sends it: same origin, the page's cookies, nothing else. */
export type CommunityRequest = {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
};

/** Form fields the 圈子 sends as numbers. */
const NUMBERS = new Set(["page", "page_size", "is_display_auth_sections"]);

/** The fields each shop request carries in `bizData`, besides `app_id` and `community_id`. */
const BIZ_FIELDS: Record<string, string[]> = {
  [COURSE_CATALOG]: [
    "course_id",
    "order",
    "p_id",
    "page",
    "page_size",
    "sub_course_id",
    "is_display_auth_sections",
  ],
  [LESSON_DETAIL]: ["resource_id", "product_id", "content_app_id", "opr_sys"],
};
const COMMUNITY_PATHS: Record<string, string> = {
  [COURSE_CATALOG]: COMMUNITY_CATALOG,
  [LESSON_DETAIL]: LESSON_DETAIL,
};

function bizValue(key: string, value: string): string | number {
  if (NUMBERS.has(key) && /^\d{1,6}$/.test(value)) return Number(value);
  // The top of the catalogue is 0; a chapter is its id.
  if (key === "p_id" && value === "0") return 0;
  return value;
}

/**
 * The 圈子's form of one of the requests `createXiaoeSite` makes (`path`, `form`, `method`): its
 * course list, a catalogue page or a lesson's details. Null for anything else (a 专栏's items, a
 * live lesson's replay lines): the 圈子 does not make those, so neither does the panel.
 */
export function communityRequest(
  ids: CommunityIds,
  path: string,
  form: Record<string, string>,
  method: "POST" | "GET" = "POST",
): CommunityRequest | null {
  if (!XIAOE_APP_ID.test(ids.appId) || !XIAOE_COMMUNITY_ID.test(ids.communityId)) return null;
  if (path === COMMUNITY_COURSES && method === "GET") {
    const query = new URLSearchParams({ ...form, community_id: ids.communityId });
    return {
      method,
      url: `${COMMUNITY_ORIGIN}${COMMUNITY_COURSES}?${query}`,
      headers: { app_id: ids.appId, login_app_id: ids.appId, "agent-type": "pc" },
    };
  }
  const fields = BIZ_FIELDS[path];
  const target = COMMUNITY_PATHS[path];
  if (method !== "POST" || !fields || !target) return null;
  const bizData: Record<string, string | number> = { app_id: ids.appId };
  for (const key of fields) {
    const value = form[key];
    if (value !== undefined) bizData[key] = bizValue(key, value);
  }
  bizData.community_id = ids.communityId;
  return {
    method,
    url: `${COMMUNITY_ORIGIN}${COMMUNITY_PREFIX}${target}`,
    headers: { "Content-Type": "application/json", app_id: ids.appId, agent_type: "pc" },
    body: JSON.stringify({ bizData }),
  };
}

// ---------------------------------------------------------------- the 圈子's courses

export type CommunityCourse = { courseId: string; title: string };

export type CommunityCourses = {
  courses: CommunityCourse[];
  /** Entries that are not 课程 (专栏 `p_…` and the like): left to the shop's course page. */
  others: number;
};

/** One page of the course list: each entry's id (a 课程's `course_…`, or another kind's) and name. */
export type CoursePage = { entries: { id: string; title: string }[]; listed: number };

const COURSE_ID = /^course_[0-9A-Za-z_-]{6,80}$/;

function words(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "";
}

/** `data.list` of the course list: only the id and `title` are read. */
export function parseCommunityCourses(data: unknown): CoursePage {
  const raw = data && typeof data === "object" ? (data as { list?: unknown }).list : undefined;
  const list = Array.isArray(raw) ? raw : [];
  const entries: CoursePage["entries"] = [];
  for (const value of list) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>;
    const id = words(item.course_id) || words(item.resource_id) || words(item.id);
    entries.push({ id, title: words(item.title) });
  }
  return { entries, listed: list.length };
}

/**
 * Every 课程 the 圈子 holds, page by page as its own page asks, until a page brings nothing new or
 * less than a full page; other kinds are only counted. `stopped` is asked before each request.
 */
export async function listCommunityCourses(
  site: Pick<XiaoeSite, "listing">,
  ids: CommunityIds,
  stopped: () => boolean,
): Promise<SiteAnswer<CommunityCourses> | "stopped"> {
  const seen = new Set<string>();
  const found: CommunityCourses = { courses: [], others: 0 };
  for (let page = 1; page <= MAX_COURSE_PAGES; page += 1) {
    if (stopped()) return "stopped";
    const answer = await site.listing(
      COMMUNITY_COURSES,
      {
        is_get_user_progress: "1",
        community_id: ids.communityId,
        page: String(page),
        page_size: String(COMMUNITY_PAGE_SIZE),
        is_select_all: "1",
      },
      parseCommunityCourses,
      "GET",
    );
    if (!answer.ok) return answer;
    let fresh = 0;
    for (const entry of answer.value.entries) {
      if (entry.id !== "" && seen.has(entry.id)) continue;
      seen.add(entry.id);
      fresh += 1;
      if (COURSE_ID.test(entry.id)) {
        found.courses.push({ courseId: entry.id, title: entry.title || "课程" });
      } else {
        found.others += 1;
      }
    }
    if (fresh === 0 || answer.value.listed < COMMUNITY_PAGE_SIZE) break;
  }
  return { ok: true, value: found };
}

/** A course's lessons as the 圈子 reaches them: live ones are marked to be left to the shop. */
export async function listCommunityLessons(
  site: Pick<XiaoeSite, "catalogPage" | "columnPage">,
  appId: string,
  course: CommunityCourse,
  stopped: () => boolean,
): Promise<SiteAnswer<XiaoeCatalog> | "stopped"> {
  return listXiaoeLessons(
    site,
    { kind: "course", courseId: course.courseId, appId, title: course.title },
    stopped,
  );
}

/**
 * The whole way, for trying it on a real 圈子 page: its courses, the first course's catalogue, and
 * the first video lesson's audio. What comes back says how far it got; the audio's address is
 * cut to its host, so nothing signed is printed.
 */
export async function probeCommunity(site: XiaoeSite, ids: CommunityIds) {
  const never = () => false;
  const courses = await listCommunityCourses(site, ids, never);
  if (courses === "stopped" || !courses.ok) return { step: "courses", courses };
  const first = courses.value.courses[0];
  if (!first) return { step: "courses", courses: courses.value };
  const catalog = await listCommunityLessons(site, ids.appId, first, never);
  if (catalog === "stopped" || !catalog.ok) return { step: "catalog", courses, catalog };
  const lessons = catalog.value.lessons;
  const lesson = lessons.find((l) => !l.live);
  if (!lesson) return { step: "catalog", courses: courses.value, lessons: lessons.length };
  const media = await lessonMedia(site, lesson);
  const audio =
    media.ok && media.value.available
      ? {
          host: new URL(media.value.request.mediaUrl).host,
          durationMs: media.value.request.durationMs,
          series: media.value.request.series,
        }
      : media;
  return {
    step: "audio",
    courses: courses.value,
    lessons: lessons.length,
    skipped: catalog.value.skipped,
    lesson: { pageUrl: lesson.pageUrl, title: lesson.title },
    audio,
  };
}
