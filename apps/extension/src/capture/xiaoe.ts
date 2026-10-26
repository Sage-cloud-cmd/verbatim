import type { ImportRequest, SeriesInput, VideoSummary } from "@verbatim/contract";
import {
  isXiaoeAudioAddress,
  isXiaoeReplayPlaylist,
  XIAOE_APP_ID,
  XIAOE_VIDEO_ID,
  xiaoeLessonUrl,
  xiaoeLiveUrl,
} from "@verbatim/core";
import type { Result } from "../lib/api";
import { placeInSeries, seriesCourse } from "./series";
import {
  courseTag,
  type LessonState,
  lessonTitle,
  type Pace,
  type RunEnd,
  type RunMode,
  type RunProgress,
  type SiteAnswer,
  type SiteFailure,
} from "./xuecheng";

// 小鹅通 courses, as a whole. A course page (专栏 `p_…` or 课程 `course_…`) lists its lessons through
// the shop's own catalogue requests; each video lesson's details carry a separate plain MP3 (signed,
// short-lived) even when the video itself is encrypted. Everything here is pure — the shop's
// requests, the clock and Verbatim come in as functions — so it can be tested.
//
// A live lesson (直播, `l_…`) that has finished has a replay instead: the live page's own
// `/_alive/api/get_lookback_list` names one signed HLS playlist per line (字节, 腾讯, 华为). Only those
// addresses are read; the playlists themselves are the server's business.
//
// The viewer's login stays in the page: the content script sends these same-origin requests with
// the page's own cookies. Only the MP3 or playlist addresses, the title, the length and the cover
// leave.

export const COLUMN_ITEMS = "/xe.course.business_go.column.items.get/2.0.0";
export const COURSE_CATALOG =
  "/xe.course.business_go.avoidlogin.e_course.resource_catalog_list.get/1.0.0";
export const LESSON_DETAIL = "/xe.course.business.video.detail_info.get/2.0.0";
/** A live lesson's replay lines, asked with GET `app_id` and `alive_id`. */
export const LOOKBACK_LIST = "/_alive/api/get_lookback_list";

/**
 * At least this long between two of the shop's requests, by what the second one is: a catalogue
 * page, or one lesson's audio (a video lesson's details, a live lesson's replay lines).
 */
export const XIAOE_CATALOG_GAP_MS = 800;
export const XIAOE_AUDIO_GAP_MS = 1_500;

/** One catalogue page asks for this many entries; the shop may send fewer or ignore it. */
export const PAGE_SIZE = 50;
const MAX_PAGES = 60;
const MAX_DEPTH = 6;
const MAX_LESSONS = 2_000;
/** This many lessons in a row without audio stops a run: the shop may be refusing on purpose. */
export const MAX_MISSES_IN_A_ROW = 3;
const COVER_MAX = 4_000;

export type XiaoeCourse = {
  kind: "column" | "course";
  /** `p_…` for a 专栏, `course_…` for a 课程. */
  courseId: string;
  /** The shop, as in `appezrn4igg1968`. */
  appId: string;
  title: string;
};

/**
 * One same-origin request answered with the parsed JSON; throws when there is none. A POST sends
 * `form` form-encoded; a GET sends it as the query.
 */
export type XiaoeTransport = (
  path: string,
  form: Record<string, string>,
  method?: "POST" | "GET",
) => Promise<unknown>;

const UNREADABLE = "小鹅通的回答看不懂，已经停下。";
const UNREACHABLE = "连不上小鹅通，已经停下。稍后再试。";

function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** The shop's own words, without anything that looks like an address, kept short. */
function shopWords(value: unknown): string {
  return collapse(text(value).replace(/https?:\/\/\S*/gi, "")).slice(0, 60);
}

/** `{ code, msg, data }`: `code` 0 is success. */
export function unwrapXiaoe(json: unknown): SiteAnswer<unknown> {
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    return { ok: false, failure: { kind: "unreachable", message: UNREADABLE } };
  }
  const body = json as { code?: unknown; msg?: unknown; data?: unknown };
  if (body.code === undefined || body.code === null || text(body.code) === "") {
    return { ok: false, failure: { kind: "unreachable", message: UNREADABLE } };
  }
  if (Number(body.code) === 0) return { ok: true, value: body.data };
  const reason = shopWords(body.msg) || `错误码 ${text(body.code)}`;
  return {
    ok: false,
    failure: { kind: "refused", message: `小鹅通拒绝了请求（${reason}），已经停下。` },
  };
}

// ---------------------------------------------------------------- catalogue entries

export type CatalogEntry =
  | { kind: "chapter"; id: string; title: string }
  | {
      kind: "lesson";
      id: string;
      title: string;
      /** 3 is a video and 4 a live lesson; the rest (图文, 音频…) are not taken. */
      resourceType: number;
      durationMs?: number;
    };

export type CatalogPage = { entries: CatalogEntry[]; total: number | null };

function shortId(value: unknown): string | null {
  const s = text(value).trim();
  return s !== "" && s.length <= 80 && /^[0-9A-Za-z_-]+$/.test(s) ? s : null;
}

function seconds(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n < 100_000 ? Math.round(n * 1000) : undefined;
}

function listOf(data: unknown): { list: unknown[]; total: number | null } {
  if (!data || typeof data !== "object") return { list: [], total: null };
  const raw = data as { list?: unknown; total?: unknown };
  const total = Number(raw.total);
  return {
    list: Array.isArray(raw.list) ? raw.list : [],
    total: Number.isSafeInteger(total) && total >= 0 ? total : null,
  };
}

/** A 专栏's items: all of them lessons, without lengths. */
export function parseColumnPage(data: unknown): CatalogPage {
  const { list, total } = listOf(data);
  const entries: CatalogEntry[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = shortId(item.resource_id);
    if (id === null) continue;
    entries.push({
      kind: "lesson",
      id,
      title: collapse(text(item.resource_title)),
      resourceType: Number(item.resource_type) || 0,
    });
  }
  return { entries, total };
}

/** A 课程's catalogue level: chapters (`chapter_type` 1) and lessons (2). */
export function parseCatalogPage(data: unknown): CatalogPage {
  const { list, total } = listOf(data);
  const entries: CatalogEntry[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const type = Number(item.chapter_type);
    if (type === 1) {
      const id = shortId(item.chapter_id);
      if (id !== null)
        entries.push({ kind: "chapter", id, title: collapse(text(item.chapter_title)) });
      continue;
    }
    if (type !== 2) continue;
    const id = shortId(item.resource_id);
    if (id === null) continue;
    const durationMs = seconds(item.video_length);
    entries.push({
      kind: "lesson",
      id,
      title: collapse(text(item.resource_title) || text(item.chapter_title)),
      resourceType: Number(item.resource_type) || 0,
      ...(durationMs === undefined ? {} : { durationMs }),
    });
  }
  return { entries, total };
}

// ---------------------------------------------------------------- a lesson's audio

/** What one lesson's details offer: its MP3, or why there is none Verbatim can take. */
export type LessonAudio =
  | { available: true; mediaUrl: string; durationMs?: number; coverUrl?: string; appId?: string }
  | { available: false; reason: string };

export const NO_AUDIO = "这节课没有单独的音频";

/**
 * `data.video_info` of a lesson's details. Only `video_audio_url` (on a host core trusts),
 * `video_length`, `patch_img_url` and `app_id` are read; `is_drm` is not a reason to skip: an
 * encrypted video still comes with a plain MP3.
 */
export function parseLessonAudio(data: unknown): LessonAudio {
  const info =
    data && typeof data === "object" ? (data as { video_info?: unknown }).video_info : undefined;
  if (!info || typeof info !== "object") return { available: false, reason: NO_AUDIO };
  const raw = info as Record<string, unknown>;
  const address = text(raw.video_audio_url).trim();
  let url: URL | null = null;
  try {
    url = address === "" ? null : new URL(address);
  } catch {
    url = null;
  }
  if (!url || url.username || url.password || url.port || !isXiaoeAudioAddress(url)) {
    return { available: false, reason: NO_AUDIO };
  }
  const audio: LessonAudio = { available: true, mediaUrl: address };
  const durationMs = seconds(raw.video_length);
  if (durationMs !== undefined) audio.durationMs = durationMs;
  const cover = text(raw.patch_img_url).trim();
  if (cover.startsWith("https://") && cover.length <= COVER_MAX) {
    try {
      new URL(cover);
      audio.coverUrl = cover;
    } catch {
      // Not an address: no cover.
    }
  }
  const appId = text(raw.app_id).trim();
  if (XIAOE_APP_ID.test(appId)) audio.appId = appId;
  return audio;
}

// ---------------------------------------------------------------- a live lesson's replay

/** What a live lesson offers: its replay's playlists, best line first, or why there is none. */
export type LiveReplay =
  | { available: true; mediaUrl: string; backupMediaUrls: string[] }
  | { available: false; reason: string };

export const NO_REPLAY = "这节直播还没有回放（或回放还在生成）";

/** Lines by how well the server downloads from them: 字节 is the fastest. */
const LINE_ORDER = ["byte", "tx", "hw"];
const ADDRESS_MAX = 12_000;
/** The import takes the best line and at most two others. */
const BACKUPS_MAX = 2;

/**
 * `data` of the replay lines: `[{ line_name, line_sharpness: [{ url, cloud, … }] }]`. Only `url`
 * (a playlist on a host core trusts for replays) and `cloud` are read. Lines are ordered 字节, 腾讯,
 * 华为, then any other, each kind in the order the shop lists it; the same address twice counts once.
 */
export function parseLiveReplay(data: unknown): LiveReplay {
  const found: { rank: number; at: number; url: string }[] = [];
  const seen = new Set<string>();
  for (const line of Array.isArray(data) ? data : []) {
    const sharpness =
      line && typeof line === "object"
        ? (line as { line_sharpness?: unknown }).line_sharpness
        : null;
    for (const raw of Array.isArray(sharpness) ? sharpness : []) {
      if (!raw || typeof raw !== "object") continue;
      const entry = raw as { url?: unknown; cloud?: unknown };
      const address = text(entry.url).trim();
      if (address === "" || address.length > ADDRESS_MAX || seen.has(address)) continue;
      let url: URL;
      try {
        url = new URL(address);
      } catch {
        continue;
      }
      if (!isXiaoeReplayPlaylist(url)) continue;
      seen.add(address);
      const rank = LINE_ORDER.indexOf(text(entry.cloud).trim().toLowerCase());
      found.push({ rank: rank === -1 ? LINE_ORDER.length : rank, at: found.length, url: address });
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.at - b.at);
  const [first, ...rest] = found.map((line) => line.url);
  if (first === undefined) return { available: false, reason: NO_REPLAY };
  return { available: true, mediaUrl: first, backupMediaUrls: rest.slice(0, BACKUPS_MAX) };
}

// ---------------------------------------------------------------- the shop's requests

/**
 * The shop's three requests, one at a time and spaced out: `XIAOE_CATALOG_GAP_MS` before a
 * catalogue page, `XIAOE_AUDIO_GAP_MS` before a lesson's details, counted from the end of the
 * request before.
 */
export function createXiaoeSite(transport: XiaoeTransport, pace: Pace) {
  let queue: Promise<unknown> = Promise.resolve();
  let last = Number.NEGATIVE_INFINITY;

  function paced(
    gap: number,
    path: string,
    form: Record<string, string>,
    method: "POST" | "GET" = "POST",
  ): Promise<{ ok: true; json: unknown } | { ok: false; failure: SiteFailure }> {
    const run = queue.then(async () => {
      const wait = last + gap - pace.now();
      if (wait > 0) await pace.sleep(wait);
      try {
        return { ok: true as const, json: await transport(path, form, method) };
      } catch {
        // Whatever went wrong is not repeated: its text could carry the request.
        return {
          ok: false as const,
          failure: { kind: "unreachable" as const, message: UNREACHABLE },
        };
      } finally {
        last = pace.now();
      }
    });
    queue = run.catch(() => undefined);
    return run;
  }

  async function listing<T>(
    path: string,
    form: Record<string, string>,
    parse: (data: unknown) => T,
    method: "POST" | "GET" = "POST",
  ): Promise<SiteAnswer<T>> {
    const sent = await paced(XIAOE_CATALOG_GAP_MS, path, form, method);
    if (!sent.ok) return sent;
    const answer = unwrapXiaoe(sent.json);
    return answer.ok ? { ok: true, value: parse(answer.value) } : answer;
  }
  const page = (
    path: string,
    form: Record<string, string>,
    parse: (data: unknown) => CatalogPage,
  ) => listing(path, form, parse);

  return {
    /** Any other list the shop's pages read (a 圈子's courses), paced like a catalogue page. */
    listing,
    columnPage(course: XiaoeCourse, pageIndex: number): Promise<SiteAnswer<CatalogPage>> {
      return page(
        COLUMN_ITEMS,
        {
          column_id: course.courseId,
          resource_id: course.courseId,
          page_index: String(pageIndex),
          page_size: String(PAGE_SIZE),
          content_app_id: "",
        },
        parseColumnPage,
      );
    },
    catalogPage(
      course: XiaoeCourse,
      parentId: string,
      pageIndex: number,
    ): Promise<SiteAnswer<CatalogPage>> {
      return page(
        COURSE_CATALOG,
        {
          app_id: course.appId,
          resource_id: "",
          course_id: course.courseId,
          p_id: parentId,
          order: "asc",
          page: String(pageIndex),
          page_size: String(PAGE_SIZE),
          sub_course_id: "",
          is_display_auth_sections: "0",
        },
        parseCatalogPage,
      );
    },
    /**
     * One lesson's audio. The shop turning this one lesson down (an error code) is an answer about
     * the lesson, not a failure; no answer at all, or one that cannot be read, is.
     */
    async lessonAudio(where: {
      videoId: string;
      productId: string;
    }): Promise<SiteAnswer<LessonAudio>> {
      const sent = await paced(XIAOE_AUDIO_GAP_MS, LESSON_DETAIL, {
        resource_id: where.videoId,
        product_id: where.productId,
        content_app_id: "",
        opr_sys: "MacIntel",
      });
      if (!sent.ok) return sent;
      const answer = unwrapXiaoe(sent.json);
      if (answer.ok) return { ok: true, value: parseLessonAudio(answer.value) };
      if (answer.failure.kind === "unreachable") return answer;
      const json = sent.json as { msg?: unknown; code?: unknown };
      const reason = shopWords(json.msg) || `小鹅通错误码 ${text(json.code)}`;
      return { ok: true, value: { available: false, reason } };
    },
    /**
     * A live lesson's replay lines, the way its page asks for them. The shop saying no (an error
     * code: no replay yet, or not for this viewer) is an answer about the lesson.
     */
    async liveReplay(where: { appId: string; aliveId: string }): Promise<SiteAnswer<LiveReplay>> {
      const sent = await paced(
        XIAOE_AUDIO_GAP_MS,
        LOOKBACK_LIST,
        { app_id: where.appId, alive_id: where.aliveId },
        "GET",
      );
      if (!sent.ok) return sent;
      const answer = unwrapXiaoe(sent.json);
      if (answer.ok) return { ok: true, value: parseLiveReplay(answer.value) };
      if (answer.failure.kind === "unreachable") return answer;
      const json = sent.json as { msg?: unknown; code?: unknown };
      const said = shopWords(json.msg) || `错误码 ${text(json.code)}`;
      return { ok: true, value: { available: false, reason: `${NO_REPLAY}：小鹅通说「${said}」` } };
    },
  };
}

export type XiaoeSite = ReturnType<typeof createXiaoeSite>;

// ---------------------------------------------------------------- titles

/** Resource types the catalogue may list, by the names people know them by. */
const KINDS: Record<number, string> = {
  1: "图文",
  2: "音频",
  3: "视频",
  4: "直播",
  20: "电子书",
  45: "AI 互动课",
  51: "文档",
};

export function kindName(resourceType: number): string {
  return KINDS[resourceType] ?? "其他";
}

const TAG_MAX = 30;

/**
 * The category a course's lessons go into: its title without a leading 【…】, cut at the first
 * comma, bar, colon or bracket, cleaned the way 学丞's tags are, at most 30 characters.
 */
export function xiaoeCourseTag(title: string): string | null {
  let name = collapse(title);
  while (/^【[^】]*】/.test(name)) name = name.replace(/^【[^】]*】\s*/, "");
  const cut = name.split(/[，,|｜:：（(]/)[0] ?? "";
  for (const candidate of [cut, name]) {
    const tag = courseTag({ alias: candidate, courseName: "" });
    if (tag !== null) return Array.from(tag).slice(0, TAG_MAX).join("");
  }
  return null;
}

// ---------------------------------------------------------------- lessons

export type XiaoeLesson = {
  videoId: string;
  /** The lesson's own name, as the catalogue shows it. */
  name: string;
  /** The chapters above it, outermost first. */
  trail: string[];
  /** What the video is called in Verbatim: trail, name and the course's hashtag. */
  title: string;
  durationMs?: number;
  /** The stable address Verbatim knows the lesson by (`xiaoeLessonUrl`, or `xiaoeLiveUrl`). */
  pageUrl: string;
  /** A live lesson (`l_…`), taken by its replay. */
  live?: true;
  /** The 专栏 or 课程 it belongs to, which the shop wants with the lesson's details. */
  productId: string;
  /** That course and the lesson's place in it (`xiaoe:<appId>:<courseId>`). */
  series?: SeriesInput;
};

export type XiaoeCatalog = {
  lessons: XiaoeLesson[];
  /** Entries that are neither video nor live lessons (图文, 音频…), by kind name. */
  skipped: Record<string, number>;
};

/**
 * One level of the catalogue, every page of it: pages are asked for in turn until one brings no
 * entry not seen before, the count reaches the shop's total, or the page limit is hit. The shop
 * may ignore the page size or misstate the total; neither makes this loop forever.
 */
async function allPages(
  fetchPage: (index: number) => Promise<SiteAnswer<CatalogPage>>,
  stopped: () => boolean,
): Promise<SiteAnswer<CatalogEntry[]> | "stopped"> {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (let index = 1; index <= MAX_PAGES; index += 1) {
    if (stopped()) return "stopped";
    const answer = await fetchPage(index);
    if (!answer.ok) return answer;
    let fresh = 0;
    for (const entry of answer.value.entries) {
      const key = `${entry.kind}:${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
      fresh += 1;
    }
    if (fresh === 0) break;
    if (answer.value.total !== null && entries.length >= answer.value.total) break;
    if (entries.length >= MAX_LESSONS) break;
  }
  return { ok: true, value: entries };
}

/**
 * Every video lesson of a course in catalogue order — a 专栏's pages, or a 课程's chapters walked
 * depth first — and what was left out. `stopped` is asked before each request.
 */
export async function listXiaoeLessons(
  site: Pick<XiaoeSite, "columnPage" | "catalogPage">,
  course: XiaoeCourse,
  stopped: () => boolean,
): Promise<SiteAnswer<XiaoeCatalog> | "stopped"> {
  if (!XIAOE_APP_ID.test(course.appId)) {
    return {
      ok: false,
      failure: { kind: "refused", message: "看不出这门课属于哪个小鹅通店铺，请刷新页面再试。" },
    };
  }
  const tag = xiaoeCourseTag(course.title);
  const lessons: XiaoeLesson[] = [];
  const skipped: Record<string, number> = {};
  const seen = new Set<string>();
  // Every lesson the panel lists (video and live alike) takes a place in the course, in
  // catalogue order; what it leaves out (图文, 音频…) takes none.
  const placed = () =>
    placeInSeries(lessons, seriesCourse("xiaoe", course.appId, course.courseId, course.title));

  const take = (entry: Extract<CatalogEntry, { kind: "lesson" }>, trail: string[]) => {
    if (lessons.length >= MAX_LESSONS || seen.has(entry.id)) return;
    seen.add(entry.id);
    const live = entry.resourceType === 4;
    const pageUrl =
      entry.resourceType === 3 && XIAOE_VIDEO_ID.test(entry.id)
        ? xiaoeLessonUrl(course.appId, entry.id)
        : live
          ? xiaoeLiveUrl(course.appId, entry.id)
          : null;
    if (pageUrl === null) {
      const kind = kindName(entry.resourceType);
      skipped[kind] = (skipped[kind] ?? 0) + 1;
      return;
    }
    const name = entry.title || "未命名";
    lessons.push({
      videoId: entry.id,
      name,
      trail,
      title: lessonTitle(trail, name, tag),
      ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
      pageUrl,
      productId: course.courseId,
      ...(live ? { live: true as const } : {}),
    });
  };

  if (course.kind === "column") {
    const all = await allPages((index) => site.columnPage(course, index), stopped);
    if (all === "stopped" || !all.ok) return all;
    for (const entry of all.value) if (entry.kind === "lesson") take(entry, []);
    return { ok: true, value: { lessons: placed(), skipped } };
  }

  const chapters = new Set<string>();
  async function walk(
    parentId: string,
    trail: string[],
    depth: number,
  ): Promise<SiteFailure | null | "stop"> {
    const level = await allPages((index) => site.catalogPage(course, parentId, index), stopped);
    if (level === "stopped") return "stop";
    if (!level.ok) return level.failure;
    for (const entry of level.value) {
      if (lessons.length >= MAX_LESSONS) return null;
      if (entry.kind === "lesson") {
        take(entry, trail);
        continue;
      }
      if (depth >= MAX_DEPTH || chapters.has(entry.id)) continue;
      chapters.add(entry.id);
      const below = await walk(entry.id, entry.title ? [...trail, entry.title] : trail, depth + 1);
      if (below !== null) return below;
    }
    return null;
  }

  const end = await walk("0", [], 0);
  if (end === "stop") return "stopped";
  if (end !== null) return { ok: false, failure: end };
  return { ok: true, value: { lessons: placed(), skipped } };
}

// ---------------------------------------------------------------- one lesson's import

export type MediaRequest = Extract<ImportRequest, { kind: "media" }>;
export type MediaOutcome =
  | { available: true; request: MediaRequest }
  | { available: false; reason: string };

function mediaRequest(
  pageUrl: string,
  title: string,
  audio: LessonAudio,
  extra: { durationMs?: number; series?: SeriesInput } = {},
) {
  if (!audio.available) return { available: false as const, reason: audio.reason };
  const durationMs = audio.durationMs ?? extra.durationMs;
  const request: MediaRequest = {
    kind: "media",
    pageUrl,
    title,
    ...(durationMs === undefined ? {} : { durationMs }),
    mediaUrl: audio.mediaUrl,
    ...(audio.coverUrl === undefined ? {} : { coverUrl: audio.coverUrl }),
    ...(extra.series === undefined ? {} : { series: extra.series }),
  };
  return { available: true as const, request };
}

function replayRequest(
  pageUrl: string,
  title: string,
  replay: LiveReplay,
  extra: { durationMs?: number; coverUrl?: string; series?: SeriesInput },
): MediaOutcome {
  if (!replay.available) return { available: false, reason: replay.reason };
  const request: MediaRequest = {
    kind: "media",
    pageUrl,
    title,
    ...(extra.durationMs === undefined ? {} : { durationMs: extra.durationMs }),
    mediaUrl: replay.mediaUrl,
    ...(replay.backupMediaUrls.length === 0 ? {} : { backupMediaUrls: replay.backupMediaUrls }),
    ...(extra.coverUrl === undefined ? {} : { coverUrl: extra.coverUrl }),
    ...(extra.series === undefined ? {} : { series: extra.series }),
  };
  return { available: true, request };
}

/** The shop a stable address (`xiaoeLessonUrl`, `xiaoeLiveUrl`) names: its first label. */
function shopOf(pageUrl: string): string {
  return new URL(pageUrl).hostname.split(".")[0] ?? "";
}

/**
 * A course lesson's import, with freshly signed addresses (they expire within a day): a video
 * lesson's MP3, or a live lesson's replay playlists.
 */
export async function lessonMedia(
  site: Pick<XiaoeSite, "lessonAudio" | "liveReplay">,
  lesson: XiaoeLesson,
): Promise<SiteAnswer<MediaOutcome>> {
  const extra = {
    ...(lesson.durationMs === undefined ? {} : { durationMs: lesson.durationMs }),
    ...(lesson.series === undefined ? {} : { series: lesson.series }),
  };
  if (lesson.live) {
    const answer = await site.liveReplay({
      appId: shopOf(lesson.pageUrl),
      aliveId: lesson.videoId,
    });
    if (!answer.ok) return answer;
    return { ok: true, value: replayRequest(lesson.pageUrl, lesson.title, answer.value, extra) };
  }
  const answer = await site.lessonAudio(lesson);
  if (!answer.ok) return answer;
  return { ok: true, value: mediaRequest(lesson.pageUrl, lesson.title, answer.value, extra) };
}

function pageTitle(title: string | undefined): string {
  return Array.from(collapse(title ?? "") || "小鹅通课程")
    .slice(0, 200)
    .join("");
}

/** The lesson page's own 「转文字」: one lesson, named by the page. */
export async function lessonMediaFor(
  site: Pick<XiaoeSite, "lessonAudio">,
  where: { appId: string; videoId: string; productId: string; title?: string },
): Promise<SiteAnswer<MediaOutcome>> {
  const pageUrl = xiaoeLessonUrl(where.appId, where.videoId);
  if (pageUrl === null) {
    return { ok: true, value: { available: false, reason: "看不出这是哪个店铺的哪节课" } };
  }
  const answer = await site.lessonAudio({ videoId: where.videoId, productId: where.productId });
  if (!answer.ok) return answer;
  return { ok: true, value: mediaRequest(pageUrl, pageTitle(where.title), answer.value) };
}

/** A live lesson page's own 「转文字」: its replay, named by the page, with the page's cover. */
export async function liveMediaFor(
  site: Pick<XiaoeSite, "liveReplay">,
  where: { appId: string; aliveId: string; title?: string; coverUrl?: string },
): Promise<SiteAnswer<MediaOutcome>> {
  const pageUrl = xiaoeLiveUrl(where.appId, where.aliveId);
  if (pageUrl === null) {
    return { ok: true, value: { available: false, reason: "看不出这是哪个店铺的哪节直播" } };
  }
  const answer = await site.liveReplay({ appId: where.appId, aliveId: where.aliveId });
  if (!answer.ok) return answer;
  const extra = where.coverUrl === undefined ? {} : { coverUrl: where.coverUrl };
  return { ok: true, value: replayRequest(pageUrl, pageTitle(where.title), answer.value, extra) };
}

// ---------------------------------------------------------------- handing lessons over

/** What is known of a lesson on this page; `reason` says why it is `unsupported`. */
export type XiaoeLessonMemory = { state: LessonState; reason?: string };

export type XiaoeVerbatimSide = {
  lookup: (pageUrl: string) => Promise<Result<VideoSummary | null>>;
  submit: (request: MediaRequest) => Promise<Result<unknown>>;
};

export type XiaoeRunDeps = {
  site: Pick<XiaoeSite, "lessonAudio" | "liveReplay">;
  verbatim: XiaoeVerbatimSide;
  /** By `videoId`. */
  memory: Map<string, XiaoeLessonMemory>;
  stopped: () => boolean;
  progress: (progress: RunProgress) => void;
};

export const TOO_MANY_MISSES = `连续 ${MAX_MISSES_IN_A_ROW} 节都拿不到音频，已经停下。稍后再试，或者先转别的章节。`;

/**
 * Goes through `lessons` in order, one at a time. Verbatim is asked first, by the lesson's stable
 * address: a lesson it has (and did not fail) costs the shop no request. In `send` mode a lesson
 * it lacks gets its MP3 address from the shop right then and is handed over. A lesson without
 * audio is passed over; three of them in a row stop the run, as do a refusal from either side,
 * Verbatim's limit on waiting videos, and `stopped`.
 */
export async function runXiaoeLessons(
  lessons: readonly XiaoeLesson[],
  mode: RunMode,
  deps: XiaoeRunDeps,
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
  let missesInARow = 0;

  for (const lesson of lessons) {
    if (deps.stopped()) return finish({ kind: "stopped" });
    const known = deps.memory.get(lesson.videoId);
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
    const found = await deps.verbatim.lookup(lesson.pageUrl);
    if (!found.ok) return finish(verbatimEnd(found));
    if (found.value && found.value.transcript.state !== "failed") {
      deps.memory.set(lesson.videoId, { state: "in_library" });
      progress.skipped += 1;
      step();
      continue;
    }
    deps.memory.set(lesson.videoId, { state: found.value ? "failed" : "new" });
    if (mode === "check") {
      step();
      continue;
    }
    if (deps.stopped()) return finish({ kind: "stopped" });
    const media = await lessonMedia(deps.site, lesson);
    if (!media.ok) return finish({ kind: "site", failure: media.failure });
    if (!media.value.available) {
      deps.memory.set(lesson.videoId, { state: "unsupported", reason: media.value.reason });
      progress.unsupported += 1;
      step();
      missesInARow += 1;
      if (missesInARow >= MAX_MISSES_IN_A_ROW) {
        return finish({ kind: "site", failure: { kind: "refused", message: TOO_MANY_MISSES } });
      }
      continue;
    }
    missesInARow = 0;
    if (deps.stopped()) return finish({ kind: "stopped" });
    const sent = await deps.verbatim.submit(media.value.request);
    if (!sent.ok) return finish(verbatimEnd(sent));
    deps.memory.set(lesson.videoId, { state: "sent" });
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
