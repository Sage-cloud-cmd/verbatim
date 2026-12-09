import type { VideoSummary } from "@verbatim/contract";
import {
  createXiaoeSite,
  listXiaoeLessons,
  type MediaRequest,
  runXiaoeLessons,
  type XiaoeCourse,
  type XiaoeLesson,
  type XiaoeSite,
  type XiaoeTransport,
  xiaoeCourseTag,
} from "../capture/xiaoe";
import {
  COMMUNITY_ORIGIN,
  type CommunityCourse,
  type CommunityCourses,
  type CommunityIds,
  communityRequest,
  LIVE_ELSEWHERE,
  listCommunityLessons,
} from "../capture/xiaoe-community";
import {
  type Course,
  courseTag,
  createSite,
  isXuechengHost,
  type Lesson,
  listLessons,
  NotSignedIn,
  type Pace,
  runLessons,
  type SiteAnswer,
  type SiteTransport,
  type VerbatimSide,
  XUECHENG_API,
  type LessonMemory as XuechengMemory,
} from "../capture/xuecheng";
import type { Result } from "../lib/api";
import type {
  CourseGroup,
  CourseLesson,
  CourseOverview,
  CourseSource,
  LessonMemory,
} from "./course-session";

// The two course sites the panel knows, each as a `CourseSource`: 学丞 (a book of sub-courses
// whose lessons are listed when opened) and 小鹅通 (a 专栏 or 课程 listed in one go, grouped by
// chapter). The sites' own requests are made here, from the page, with the viewer's own login;
// nothing of that login leaves the page.

/** Requests to a site that get no answer in this time count as unanswered. */
const SITE_TIMEOUT_MS = 15_000;

export const realPace: Pace = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

// ---------------------------------------------------------------- 学丞

/**
 * 学丞's requests as its page makes them: the same headers its request interceptor sets, the
 * login token read from the page's storage on every request. The token goes to the site and
 * nowhere else; errors never carry it.
 */
export const xuechengTransport: SiteTransport = async ({ method, path, params }) => {
  const token = localStorage.getItem("accessToken") || localStorage.getItem("access_token");
  if (!token) throw new NotSignedIn();
  const rid = localStorage.getItem("browser_uuid");
  const now = Date.now();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "X-App-ID": "com.ixuechengpc",
    "X-Auth-Timestamp": String(now),
    "X-Auth-Source": "4",
    "X-App-Version": "1.0.0",
    "X-App-channel": "pc",
    "X-Request-ID": `pc-${now}-${crypto.randomUUID()}`,
    ...(rid ? { "X-USER-Rid": rid } : {}),
  };
  const query = new URLSearchParams(params);
  // The site's API answers its own origin only: the requests go where the page is.
  if (!isXuechengHost(location.hostname)) throw new Error("no answer");
  const url = `${location.origin}${XUECHENG_API}${path}`;
  const response =
    method === "GET"
      ? await fetch(`${url}?${query}`, {
          method,
          headers,
          credentials: "same-origin",
          signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
        })
      : await fetch(url, {
          method,
          headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
          body: query.toString(),
          credentials: "same-origin",
          signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
        });
  if (!response.ok) throw new Error("no answer");
  return (await response.json()) as unknown;
};

function lessonCount(n: number): string {
  return `${n} 节`;
}

/** A 学丞 book: its sub-courses are the groups, each listed when first opened. */
export function xuechengSource(
  bookId: string,
  verbatim: VerbatimSide,
  transport: SiteTransport = xuechengTransport,
  pace: Pace = realPace,
): CourseSource<Lesson> {
  const site = createSite(transport, pace);
  const courses = new Map<string, Course>();
  const memory = new Map<string, XuechengMemory>();
  return {
    memory: memory as Map<string, LessonMemory>,
    async load() {
      const answer = await site.book(bookId);
      if (!answer.ok) return answer;
      const book = answer.value;
      const groups: CourseGroup<Lesson>[] = book.courses.map((course) => {
        courses.set(course.courseId, course);
        const other = course.alias && course.courseName !== course.alias ? course.courseName : "";
        return {
          id: course.courseId,
          name: course.alias || course.courseName || "课程",
          meta: [other, lessonCount(course.videoCount)].filter(Boolean).join(" · "),
          tag: courseTag(course),
          lessons: null,
        };
      });
      return {
        ok: true,
        value: {
          title: book.bookName,
          note: book.owned ? null : "这门课没买，只能转免费的课节。",
          groups,
        },
      };
    },
    async list(group, stopped) {
      const course = courses.get(group.id);
      if (!course) return { ok: true, value: [] };
      return listLessons(site, bookId, course, stopped);
    },
    run(lessons, mode, deps) {
      return runLessons(lessons, mode, { site, verbatim, memory, ...deps });
    },
  };
}

// ---------------------------------------------------------------- 小鹅通

/**
 * The shop's requests, as its own pages make them: a same-origin form POST (or, for a live
 * lesson's replay lines, a GET with the form as the query) that carries the viewer's cookies.
 * Nothing is added; the answer is read as JSON.
 */
export const xiaoeTransport: XiaoeTransport = async (path, form, method = "POST") => {
  const query = new URLSearchParams(form).toString();
  const response =
    method === "GET"
      ? await fetch(`${path}?${query}`, {
          method,
          credentials: "include",
          redirect: "error",
          signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
        })
      : await fetch(path, {
          method,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: query,
          credentials: "include",
          redirect: "error",
          signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
        });
  if (!response.ok) throw new Error("no answer");
  return (await response.json()) as unknown;
};

/** A 小鹅通 lesson as the panel lists it: its id is the lesson's own (`v_…`, or `l_…` for live). */
export type XiaoePanelLesson = XiaoeLesson & CourseLesson;

/** `2 小时 5 分`, `45 分`; empty when nothing is known. */
function totalLength(lessons: readonly { durationMs?: number }[]): string {
  const ms = lessons.reduce((sum, lesson) => sum + (lesson.durationMs ?? 0), 0);
  const minutes = Math.round(ms / 60_000);
  if (minutes <= 0) return "";
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}` : `${minutes} 分`;
}

/** Lessons of a course in catalogue order, grouped by their outermost chapter. */
export function chapterGroups(
  lessons: readonly XiaoePanelLesson[],
  tag: string | null,
  single: boolean,
): CourseGroup<XiaoePanelLesson>[] {
  const groups: CourseGroup<XiaoePanelLesson>[] = [];
  const byName = new Map<string, CourseGroup<XiaoePanelLesson>>();
  for (const lesson of lessons) {
    const name = single ? "全部课节" : (lesson.trail[0] ?? "未分章节");
    let group = byName.get(name);
    if (!group) {
      group = { id: `g${groups.length}`, name, meta: "", tag, lessons: [] };
      byName.set(name, group);
      groups.push(group);
    }
    group.lessons?.push(lesson);
  }
  for (const group of groups) {
    const list = group.lessons ?? [];
    group.meta = [lessonCount(list.length), totalLength(list)].filter(Boolean).join(" · ");
  }
  return groups;
}

/** What was left out of a course, as one short line; null when nothing was. */
export function skippedNote(skipped: Record<string, number>): string | null {
  const parts = Object.entries(skipped)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => `${kind} ${n} 节`);
  return parts.length === 0 ? null : `另有${parts.join("、")}，不是视频，不转。`;
}

/** A 小鹅通 专栏 or 课程: listed in one go when the panel opens, grouped by chapter. */
export function xiaoeSource(
  course: XiaoeCourse,
  verbatim: {
    lookup: (pageUrl: string) => Promise<Result<VideoSummary | null>>;
    submit: (request: MediaRequest) => Promise<Result<unknown>>;
  },
  transport: XiaoeTransport = xiaoeTransport,
  pace: Pace = realPace,
): CourseSource<XiaoePanelLesson> {
  const site = createXiaoeSite(transport, pace);
  const memory = new Map<string, LessonMemory>();
  return {
    memory,
    async load(stopped) {
      const listed = await listXiaoeLessons(site, course, stopped);
      if (listed === "stopped" || !listed.ok) return listed;
      const lessons = listed.value.lessons.map((lesson) => ({ ...lesson, id: lesson.videoId }));
      const overview: CourseOverview<XiaoePanelLesson> = {
        title: course.title,
        note: skippedNote(listed.value.skipped),
        groups: chapterGroups(lessons, xiaoeCourseTag(course.title), course.kind === "column"),
      };
      return { ok: true, value: overview };
    },
    async list(group) {
      return { ok: true, value: group.lessons ?? [] };
    },
    run(lessons, mode, deps) {
      return runXiaoeLessons(lessons, mode, { site, verbatim, memory, ...deps });
    },
  };
}

// ---------------------------------------------------------------- 小鹅通 圈子

/**
 * A 圈子's requests, as its own page makes them (`communityRequest`): to the 圈子's own origin
 * only, from a page on it, with the page's cookies and nothing added; a redirect is an error.
 * Anything the 圈子 does not ask for is not sent.
 */
export function communityTransport(
  ids: CommunityIds,
  where: { origin: () => string; fetch: (url: string, init: RequestInit) => Promise<Response> } = {
    origin: () => location.origin,
    fetch: (input, init) => fetch(input, init),
  },
): XiaoeTransport {
  return async (path, form, method = "POST") => {
    const request = communityRequest(ids, path, form, method);
    if (request === null || where.origin() !== COMMUNITY_ORIGIN) throw new Error("not here");
    const response = await where.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.timeout(SITE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("no answer");
    return (await response.json()) as unknown;
  };
}

/** The 圈子's courses, read once and kept while they were read without trouble. */
export type CommunityCourseList = (
  stopped: () => boolean,
) => Promise<SiteAnswer<CommunityCourses> | "stopped">;

/** `另有 2 个专栏等，还不支持，请到店铺课程页转。`; null for none. */
export function othersNote(others: number): string | null {
  return others > 0 ? `另有 ${others} 个专栏等，还不支持，请到店铺课程页转。` : null;
}

/**
 * A 小鹅通 圈子's 课程. One course is shown as on the shop's course page, by chapter; several are
 * each a group of their own, listed when opened. A live lesson's replay is out of the 圈子's
 * reach: it shows as not taken.
 */
export function xiaoeCommunitySource(
  community: CommunityIds,
  verbatim: {
    lookup: (pageUrl: string) => Promise<Result<VideoSummary | null>>;
    submit: (request: MediaRequest) => Promise<Result<unknown>>;
  },
  deps: { site: XiaoeSite; courses: CommunityCourseList },
): CourseSource<XiaoePanelLesson> {
  const { site } = deps;
  const memory = new Map<string, LessonMemory>();
  const byId = new Map<string, CommunityCourse>();

  async function lessonsOf(course: CommunityCourse, stopped: () => boolean) {
    const listed = await listCommunityLessons(site, community.appId, course, stopped);
    if (listed === "stopped" || !listed.ok) return listed;
    const lessons = listed.value.lessons.map((lesson) => {
      if (lesson.live && !memory.has(lesson.videoId)) {
        memory.set(lesson.videoId, { state: "unsupported", reason: LIVE_ELSEWHERE });
      }
      return { ...lesson, id: lesson.videoId };
    });
    return { ok: true as const, value: { lessons, skipped: listed.value.skipped } };
  }

  return {
    memory,
    async load(stopped) {
      const listed = await deps.courses(stopped);
      if (listed === "stopped" || !listed.ok) return listed;
      const { courses, others } = listed.value;
      for (const course of courses) byId.set(course.courseId, course);
      const [only] = courses;
      if (courses.length === 1 && only) {
        const lessons = await lessonsOf(only, stopped);
        if (lessons === "stopped" || !lessons.ok) return lessons;
        const notes = [skippedNote(lessons.value.skipped), othersNote(others)];
        const overview: CourseOverview<XiaoePanelLesson> = {
          title: only.title,
          note: notes.filter(Boolean).join("") || null,
          groups: chapterGroups(lessons.value.lessons, xiaoeCourseTag(only.title), false),
        };
        return { ok: true, value: overview };
      }
      const overview: CourseOverview<XiaoePanelLesson> = {
        title: courses.length > 0 ? `圈子里的 ${courses.length} 门课` : "圈子课程",
        note: othersNote(others),
        groups: courses.map((course) => ({
          id: course.courseId,
          name: course.title,
          meta: "",
          tag: xiaoeCourseTag(course.title),
          lessons: null,
        })),
        actions: { group: "转录整门课", whole: null },
        empty: "这个圈子里没有课程。",
      };
      return { ok: true, value: overview };
    },
    async list(group, stopped) {
      const course = byId.get(group.id);
      if (!course) return { ok: true, value: [] };
      const lessons = await lessonsOf(course, stopped);
      if (lessons === "stopped" || !lessons.ok) return lessons;
      group.meta = [lessonCount(lessons.value.lessons.length), totalLength(lessons.value.lessons)]
        .filter(Boolean)
        .join(" · ");
      return { ok: true, value: lessons.value.lessons };
    },
    run(lessons, mode, deps) {
      return runXiaoeLessons(lessons, mode, { site, verbatim, memory, ...deps });
    },
  };
}
