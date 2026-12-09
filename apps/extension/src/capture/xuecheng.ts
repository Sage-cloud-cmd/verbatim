import type { ImportRequest, SeriesInput, VideoSummary } from "@verbatim/contract";
import type { Result } from "../lib/api";
import { placeInSeries, seriesCourse } from "./series";

// 学丞教育 (ixuecheng.cn) courses. A course page lists sub-courses (四级单词, 四级专项…) whose lessons
// open in a modal player, so a lesson has no address of its own: what Verbatim gets is the lesson
// video's own plain MP4 address, which the site hands its signed-in viewer. Everything here is
// pure — the site's requests, the clock and Verbatim come in as functions — so it can be tested.
//
// The site's login token stays in the page: the content script reads it for these three
// same-origin requests and nothing else. Only the MP4 address, the title and the duration leave.

/**
 * The site answers on both names, and its own links lead to either: a course opened from its
 * navigation was on www.ixuecheng.cn (2026-12-09), where the extension used to see nothing.
 */
export const XUECHENG_HOSTS: readonly string[] = ["ixuecheng.cn", "www.ixuecheng.cn"];
export const XUECHENG_API = "/api/main";

/** Whether a host name is the 学丞 site itself (not its image host, not a look-alike). */
export function isXuechengHost(host: string): boolean {
  return XUECHENG_HOSTS.includes(host.toLowerCase());
}

/** A lesson video as the site serves it: plain MP4, unsigned. Anything else is not taken. */
export const LESSON_VIDEO =
  /^https:\/\/img\.ixuecheng\.cn\/upload\/videos\/\d{4}\/\d{2}\/[0-9a-f]{32}(?:_[a-z0-9]{1,8})?\.mp4$/;

export function isLessonVideo(value: unknown): value is string {
  return typeof value === "string" && LESSON_VIDEO.test(value);
}

/** At least this long between two of the site's requests, by what the second one is. */
export const CATALOG_GAP_MS = 800;
export const RESOURCE_GAP_MS = 1_500;

/** The contract's title ceiling (`Title`). */
const TITLE_MAX = 200;
/** No catalogue goes deeper than this, nor lists more lessons. */
const MAX_DEPTH = 6;
const MAX_LESSONS = 2_000;

/** `https://ixuecheng.cn/detail?id=<bookId>&type=2`: one course's page. */
export function coursePage(value: string | undefined | null): { bookId: string } | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !isXuechengHost(url.hostname)) return null;
  if (url.username || url.password || (url.port && url.port !== "443")) return null;
  if (url.pathname !== "/detail" || url.searchParams.get("type") !== "2") return null;
  const id = url.searchParams.get("id") ?? "";
  return /^[0-9A-Za-z_-]{1,64}$/.test(id) ? { bookId: id } : null;
}

// ---------------------------------------------------------------- the site's answers

export type CatalogNode = {
  id: string;
  title: string;
  /** `"3"` is a lesson video; anything else is a catalogue node with children of its own. */
  type: string;
  videoDuration: string;
  path: string;
};

export type Course = {
  courseId: string;
  alias: string;
  courseName: string;
  videoCount: number;
  videos: CatalogNode[];
};

export type Book = {
  bookId: string;
  bookName: string;
  videoCount: number;
  /** `isOwn === "1"`: the viewer bought it. */
  owned: boolean;
  courses: Course[];
};

/**
 * Why the site's part stopped. `login`: no token in the page, or the site says it expired;
 * `refused`: any other error code; `unreachable`: no usable answer at all.
 */
export type SiteFailure = { kind: "login" | "refused" | "unreachable"; message: string };
export type SiteAnswer<T> = { ok: true; value: T } | { ok: false; failure: SiteFailure };

export const NOT_SIGNED_IN = "请先在学丞登录，再点一次。";
export const LOGIN_EXPIRED = "学丞登录已过期，请刷新页面重新登录。";
const UNREACHABLE = "连不上学丞，已经停下。稍后再试。";

/** The transport throws this when the page holds no login token. */
export class NotSignedIn extends Error {}

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function id(value: unknown): string | null {
  const s = text(value).trim();
  return s !== "" && s.length <= 64 ? s : null;
}

/** `{ success, errorCode, errorMsg, data }`: `errorCode` 100 is success, 9403 an expired login. */
export function unwrap(json: unknown): SiteAnswer<unknown> {
  if (!json || typeof json !== "object") {
    return { ok: false, failure: { kind: "unreachable", message: UNREACHABLE } };
  }
  const body = json as { errorCode?: unknown; errorMsg?: unknown; data?: unknown };
  const code = Number(body.errorCode);
  if (code === 100) return { ok: true, value: body.data };
  if (code === 9403) return { ok: false, failure: { kind: "login", message: LOGIN_EXPIRED } };
  const reason = text(body.errorMsg).trim().slice(0, 80) || `错误码 ${text(body.errorCode)}`;
  return {
    ok: false,
    failure: { kind: "refused", message: `学丞拒绝了请求（${reason}），已经停下。` },
  };
}

export function parseNodes(data: unknown): CatalogNode[] {
  if (!Array.isArray(data)) return [];
  const nodes: CatalogNode[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const node = raw as Record<string, unknown>;
    const nodeId = id(node.id);
    if (nodeId === null) continue;
    nodes.push({
      id: nodeId,
      title: text(node.title).trim(),
      type: text(node.type),
      videoDuration: text(node.videoDuration).trim(),
      path: text(node.path),
    });
  }
  return nodes;
}

export function parseBook(data: unknown): Book | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const bookId = id(raw.bookId);
  if (bookId === null) return null;
  const courses: Course[] = [];
  for (const item of Array.isArray(raw.courses) ? raw.courses : []) {
    if (!item || typeof item !== "object") continue;
    const course = item as Record<string, unknown>;
    const courseId = id(course.courseId);
    if (courseId === null) continue;
    courses.push({
      courseId,
      alias: text(course.alias).trim(),
      courseName: text(course.courseName).trim(),
      videoCount: Math.max(0, Number(course.videoCount) || 0),
      videos: parseNodes(course.videos),
    });
  }
  return {
    bookId,
    bookName: text(raw.bookName).trim(),
    videoCount: Math.max(0, Number(raw.videoCount) || 0),
    owned: text(raw.isOwn) === "1",
    courses,
  };
}

/** The lesson's MP4 address from `toResource`; null for anything else (live, HLS only, empty). */
export function parseResource(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const url = (data as { videoUrl?: unknown }).videoUrl;
  return isLessonVideo(url) ? url : null;
}

// ---------------------------------------------------------------- titles and durations

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/**
 * The category a course's lessons go into: its alias (or name) as one hashtag Verbatim recognises
 * (`splitHashtags` in core: letters, digits, `_`, `-`, `·`, not only digits). Null when nothing
 * usable is left.
 */
export function courseTag(course: Pick<Course, "alias" | "courseName">): string | null {
  for (const name of [course.alias, course.courseName]) {
    const tag = Array.from(name.replace(/[^\p{L}\p{M}\p{N}_\-·]/gu, ""))
      .slice(0, 100)
      .join("");
    if (tag !== "" && !/^[0-9]+$/.test(tag)) return tag;
  }
  return null;
}

/** `Unit 1 · Lesson 1(space~noticeable) #四级单词`, clipped to the contract's ceiling, tag kept. */
export function lessonTitle(trail: readonly string[], name: string, tag: string | null): string {
  const words = [...trail, name].map(collapse).filter((part) => part !== "");
  const base = words.join(" · ") || "学丞课程";
  const suffix = tag === null ? "" : ` #${tag}`;
  const room = TITLE_MAX - suffix.length;
  if (base.length <= room) return `${base}${suffix}`;
  let cut = room - 1;
  // Never split a character made of two UTF-16 units.
  if (/[\uDC00-\uDFFF]/.test(base.charAt(cut))) cut -= 1;
  return `${base.slice(0, cut).trimEnd()}…${suffix}`;
}

/** `58:14` or `1:02:03` → milliseconds; undefined for anything else. */
export function parseDuration(value: string): number | undefined {
  const match = /^(?:(\d{1,3}):)?(\d{1,3}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const hours = match[1] === undefined ? 0 : Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (seconds > 59 || (match[1] !== undefined && minutes > 59)) return undefined;
  const ms = ((hours * 60 + minutes) * 60 + seconds) * 1000;
  return ms > 0 ? ms : undefined;
}

// ---------------------------------------------------------------- the site's requests

/**
 * One request to `/api/main<path>`, answered with the parsed JSON. The content script's version
 * adds the page's own headers (its login token among them); it throws `NotSignedIn` when the
 * page has no token and anything else when there is no usable answer.
 */
export type SiteTransport = (request: {
  method: "GET" | "POST";
  path: string;
  params: Record<string, string>;
}) => Promise<unknown>;

export type Pace = { now: () => number; sleep: (ms: number) => Promise<void> };

/**
 * The site's three requests, one at a time and spaced out: `CATALOG_GAP_MS` before a catalogue
 * request, `RESOURCE_GAP_MS` before a lesson's video, counted from the end of the request before.
 */
export function createSite(transport: SiteTransport, pace: Pace) {
  let queue: Promise<unknown> = Promise.resolve();
  let last = Number.NEGATIVE_INFINITY;

  function paced(
    gap: number,
    method: "GET" | "POST",
    path: string,
    params: Record<string, string>,
  ): Promise<SiteAnswer<unknown>> {
    const run = queue.then(async (): Promise<SiteAnswer<unknown>> => {
      const wait = last + gap - pace.now();
      if (wait > 0) await pace.sleep(wait);
      try {
        return unwrap(await transport({ method, path, params }));
      } catch (error) {
        if (error instanceof NotSignedIn) {
          return { ok: false, failure: { kind: "login", message: NOT_SIGNED_IN } };
        }
        // Whatever went wrong is not repeated: its text could carry the request's headers.
        return { ok: false, failure: { kind: "unreachable", message: UNREACHABLE } };
      } finally {
        last = pace.now();
      }
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    async book(bookId: string): Promise<SiteAnswer<Book>> {
      const answer = await paced(CATALOG_GAP_MS, "GET", "/book/detail", { bookId });
      if (!answer.ok) return answer;
      const book = parseBook(answer.value);
      return book
        ? { ok: true, value: book }
        : {
            ok: false,
            failure: { kind: "refused", message: "学丞返回的课程信息看不懂，已经停下。" },
          };
    },
    async children(where: LessonPlace): Promise<SiteAnswer<CatalogNode[]>> {
      const answer = await paced(CATALOG_GAP_MS, "GET", "/book/getCatalogDetail", {
        path: where.path,
        bookId: where.bookId,
        courseId: where.courseId,
        catalogId: where.id,
      });
      return answer.ok ? { ok: true, value: parseNodes(answer.value) } : answer;
    },
    /** The lesson's MP4 address, or null when the site offers none the server can take. */
    async lessonVideo(where: LessonPlace): Promise<SiteAnswer<string | null>> {
      const answer = await paced(RESOURCE_GAP_MS, "POST", "/course/toResource", {
        path: where.path,
        bookId: where.bookId,
        courseId: where.courseId,
        resourceId: where.id,
      });
      return answer.ok ? { ok: true, value: parseResource(answer.value) } : answer;
    },
  };
}

export type Site = ReturnType<typeof createSite>;

// ---------------------------------------------------------------- lessons

/** What the site needs to name a catalogue node or a lesson. */
export type LessonPlace = { id: string; path: string; bookId: string; courseId: string };

export type Lesson = LessonPlace & {
  /** The lesson's own name, as the catalogue shows it. */
  name: string;
  /** The catalogue nodes above it, outermost first ("第二部分", "01 写作篇"). */
  trail: string[];
  /** What the video is called in Verbatim: trail, name and the course's hashtag. */
  title: string;
  durationMs?: number;
  /** The sub-course it belongs to and its place there (`xuecheng:<bookId>:<courseId>`). */
  series?: SeriesInput;
};

/**
 * Every lesson of a course in catalogue order: the lessons listed with the course, and the
 * children of each catalogue node fetched in turn, depth first. `stopped` is asked before each
 * request; "stopped" is the answer when it said yes.
 */
export async function listLessons(
  site: Pick<Site, "children">,
  bookId: string,
  course: Course,
  stopped: () => boolean,
): Promise<SiteAnswer<Lesson[]> | "stopped"> {
  const tag = courseTag(course);
  const lessons: Lesson[] = [];
  const seen = new Set<string>();

  async function walk(
    nodes: CatalogNode[],
    trail: string[],
    depth: number,
  ): Promise<SiteFailure | null | "stop"> {
    for (const node of nodes) {
      if (lessons.length >= MAX_LESSONS) return null;
      const place = { id: node.id, path: node.path, bookId, courseId: course.courseId };
      if (node.type === "3") {
        if (seen.has(`l:${node.id}`)) continue;
        seen.add(`l:${node.id}`);
        const durationMs = parseDuration(node.videoDuration);
        lessons.push({
          ...place,
          name: collapse(node.title) || "未命名",
          trail,
          title: lessonTitle(trail, node.title, tag),
          ...(durationMs === undefined ? {} : { durationMs }),
        });
        continue;
      }
      if (depth >= MAX_DEPTH || seen.has(`c:${node.id}`)) continue;
      seen.add(`c:${node.id}`);
      if (stopped()) return "stop";
      const children = await site.children(place);
      if (!children.ok) return children.failure;
      const below = await walk(
        children.value,
        collapse(node.title) ? [...trail, collapse(node.title)] : trail,
        depth + 1,
      );
      if (below !== null) return below;
    }
    return null;
  }

  const end = await walk(course.videos, [], 0);
  if (end === "stop") return "stopped";
  if (end !== null) return { ok: false, failure: end };
  // Its place among every lesson the sub-course lists, named as its tag is (alias first).
  const series = seriesCourse(
    "xuecheng",
    bookId,
    course.courseId,
    course.alias || course.courseName,
  );
  return { ok: true, value: placeInSeries(lessons, series) };
}

// ---------------------------------------------------------------- handing lessons over

/**
 * What is known of a lesson on this page: `video` is its MP4 address (null: the site offers none
 * Verbatim can take), absent until asked; `state` what Verbatim said of it.
 */
export type LessonState = "unknown" | "new" | "in_library" | "failed" | "unsupported" | "sent";
export type LessonMemory = { video?: string | null; state: LessonState };

export type VerbatimSide = {
  lookup: (pageUrl: string) => Promise<Result<VideoSummary | null>>;
  submit: (request: Extract<ImportRequest, { kind: "link" }>) => Promise<Result<unknown>>;
};

/** `check`: find out each lesson's state; `send`: also hand over what Verbatim does not have. */
export type RunMode = "check" | "send";

export type RunProgress = {
  mode: RunMode;
  total: number;
  /** Lessons dealt with so far, whatever came of them. */
  done: number;
  sent: number;
  /** Already in Verbatim. */
  skipped: number;
  unsupported: number;
};

export type RunEnd =
  | { kind: "done" }
  | { kind: "stopped" }
  /** Verbatim holds as many waiting videos of this person as it allows. */
  | { kind: "limit"; message: string }
  | { kind: "site"; failure: SiteFailure }
  | { kind: "verbatim"; message: string; unauthorized: boolean };

export type RunDeps = {
  site: Pick<Site, "lessonVideo">;
  verbatim: VerbatimSide;
  memory: Map<string, LessonMemory>;
  stopped: () => boolean;
  progress: (progress: RunProgress) => void;
};

/** States a lesson is not sent again from. */
export function settled(state: LessonState | undefined): boolean {
  return state === "in_library" || state === "sent" || state === "unsupported";
}

/**
 * Goes through `lessons` in order, one at a time: the lesson's MP4 address from the site (once per
 * page), then Verbatim's lookup of it; in `send` mode a lesson Verbatim does not have (or whose
 * transcript failed) is handed over. It stops at the first refusal from either side, when
 * Verbatim says this person has too many videos waiting, or when `stopped` turns true.
 */
export async function runLessons(
  lessons: readonly Lesson[],
  mode: RunMode,
  deps: RunDeps,
): Promise<{ end: RunEnd; progress: RunProgress }> {
  const progress: RunProgress = {
    mode,
    total: lessons.length,
    done: 0,
    sent: 0,
    skipped: 0,
    unsupported: 0,
  };
  const finish = (end: RunEnd) => ({ end, progress: { ...progress } });
  const step = () => {
    progress.done += 1;
    deps.progress({ ...progress });
  };
  deps.progress({ ...progress });

  for (const lesson of lessons) {
    if (deps.stopped()) return finish({ kind: "stopped" });
    const known = deps.memory.get(lesson.id);
    if (known?.state === "in_library" || known?.state === "sent") {
      progress.skipped += 1;
      step();
      continue;
    }
    if (known?.state === "unsupported") {
      progress.unsupported += 1;
      step();
      continue;
    }
    let video = known?.video;
    if (video === undefined) {
      const answer = await deps.site.lessonVideo(lesson);
      if (!answer.ok) return finish({ kind: "site", failure: answer.failure });
      video = answer.value;
      deps.memory.set(lesson.id, { video, state: video === null ? "unsupported" : "unknown" });
    }
    if (video === null) {
      progress.unsupported += 1;
      step();
      continue;
    }
    const found = await deps.verbatim.lookup(video);
    if (!found.ok) return finish(verbatimEnd(found));
    if (found.value && found.value.transcript.state !== "failed") {
      deps.memory.set(lesson.id, { video, state: "in_library" });
      progress.skipped += 1;
      step();
      continue;
    }
    deps.memory.set(lesson.id, { video, state: found.value ? "failed" : "new" });
    if (mode === "check") {
      step();
      continue;
    }
    if (deps.stopped()) return finish({ kind: "stopped" });
    const sent = await deps.verbatim.submit({
      kind: "link",
      pageUrl: video,
      title: lesson.title,
      ...(lesson.durationMs === undefined ? {} : { durationMs: lesson.durationMs }),
      ...(lesson.series === undefined ? {} : { series: lesson.series }),
    });
    if (!sent.ok) return finish(verbatimEnd(sent));
    deps.memory.set(lesson.id, { video, state: "sent" });
    progress.sent += 1;
    step();
  }
  return finish({ kind: "done" });
}

function verbatimEnd(failure: { message: string; code?: string | undefined }): RunEnd {
  if (failure.code === "limit_reached") return { kind: "limit", message: failure.message };
  return {
    kind: "verbatim",
    message: failure.message,
    unauthorized: failure.code === "unauthorized",
  };
}
