import { expect, test } from "bun:test";
import { Title, type VideoSummary } from "@verbatim/contract";
import { splitHashtags } from "@verbatim/core";
import type { Result } from "../lib/api";
import {
  COLUMN_ITEMS,
  COURSE_CATALOG,
  createXiaoeSite,
  LESSON_DETAIL,
  LOOKBACK_LIST,
  lessonMediaFor,
  listXiaoeLessons,
  liveMediaFor,
  MAX_MISSES_IN_A_ROW,
  type MediaRequest,
  NO_REPLAY,
  parseLessonAudio,
  parseLiveReplay,
  runXiaoeLessons,
  TOO_MANY_MISSES,
  XIAOE_AUDIO_GAP_MS,
  XIAOE_CATALOG_GAP_MS,
  type XiaoeCourse,
  type XiaoeLesson,
  type XiaoeLessonMemory,
  type XiaoeTransport,
  xiaoeCourseTag,
} from "./xiaoe";

const APP = "appezrn4igg1968";
const vid = (n: number) => `v_${n.toString(16).padStart(24, "0")}`;
const mp3 = (n: number) =>
  `https://encrypt-k-vod.xet.tech/9764/b9/v.f1010.mp3?sign=s${n}&t=6adf7bae&us=x&whref=*.pomoho.com`;

const COLUMN: XiaoeCourse = {
  kind: "column",
  courseId: "p_6602765ae4b0694cfcd84192",
  appId: "apphxnsyo2v3845",
  title: "卡咔英语-无忧班「6合1」",
};
const COURSE: XiaoeCourse = {
  kind: "course",
  courseId: "course_39WEKNdE47BQgPKkkDBtAoIejU5",
  appId: APP,
  title: "【实战课程】大模型应用开发实战，Agent+MCP+RAG+Skill+SpringAI",
};

/** A clock that only moves when slept on, and a log of when each request was sent. */
function fakePace() {
  let now = 0;
  return {
    pace: {
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
      },
    },
    advance: (ms: number) => {
      now += ms;
    },
    at: () => now,
  };
}

type Call = { path: string; form: Record<string, string>; at: number; method?: "GET" };

function shop(answer: (path: string, form: Record<string, string>) => unknown) {
  const clock = fakePace();
  const calls: Call[] = [];
  const transport: XiaoeTransport = async (path, form, method) => {
    calls.push({ path, form, at: clock.at(), ...(method === "GET" ? { method } : {}) });
    const value = answer(path, form);
    if (value instanceof Error) throw value;
    return value;
  };
  return { site: createXiaoeSite(transport, clock.pace), calls, clock };
}

const ok = (data: unknown) => ({ code: 0, msg: "success", data });
const columnItem = (n: number, type = 3) => ({
  app_id: "apphxnsyo2v3845",
  resource_id: type === 3 ? vid(n) : `i_${n.toString(16).padStart(24, "0")}`,
  resource_title: `1.${n} 第 ${n} 课`,
  resource_type: type,
});

// ---------------------------------------------------------------- 专栏

test("a 专栏 is read page by page until the shop's total is reached", async () => {
  const items = Array.from({ length: 120 }, (_, i) => columnItem(i + 1));
  const { site, calls } = shop((_path, form) => {
    const index = Number(form.page_index);
    return ok({ list: items.slice((index - 1) * 50, index * 50), total: 120 });
  });
  const listed = await listXiaoeLessons(site, COLUMN, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  expect(listed.value.lessons.map((l) => l.videoId)).toEqual(items.map((i) => i.resource_id));
  expect(calls.map((c) => c.form.page_index)).toEqual(["1", "2", "3"]);
  expect(calls[0]).toMatchObject({
    path: COLUMN_ITEMS,
    form: { column_id: COLUMN.courseId, resource_id: COLUMN.courseId, page_size: "50" },
  });
});

test("a shop that ignores the page size or misstates the total does not loop forever", async () => {
  // Always the same 10 items, and a total it never reaches.
  const items = Array.from({ length: 10 }, (_, i) => columnItem(i + 1));
  const { site, calls } = shop(() => ok({ list: items, total: 999 }));
  const listed = await listXiaoeLessons(site, COLUMN, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  expect(listed.value.lessons).toHaveLength(10);
  // The second page brought nothing new: that is where it stops.
  expect(calls).toHaveLength(2);

  // A total smaller than what is there: what the page brought is kept, no further page asked.
  const short = shop(() => ok({ list: items, total: 3 }));
  const kept = await listXiaoeLessons(short.site, COLUMN, () => false);
  if (kept === "stopped" || !kept.ok) throw new Error("expected lessons");
  expect(kept.value.lessons).toHaveLength(10);
  expect(short.calls).toHaveLength(1);
});

test("entries that are not video lessons are counted by kind, not listed", async () => {
  const { site } = shop(() =>
    ok({ list: [columnItem(1), columnItem(2, 1), columnItem(3, 2), columnItem(4, 1)], total: 4 }),
  );
  const listed = await listXiaoeLessons(site, COLUMN, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  expect(listed.value.lessons.map((l) => l.videoId)).toEqual([vid(1)]);
  expect(listed.value.skipped).toEqual({ 图文: 2, 音频: 1 });
});

test("each lesson is known by the shop's 手机版 address and titled with the course's tag", async () => {
  const { site } = shop(() => ok({ list: [columnItem(7)], total: 1 }));
  const listed = await listXiaoeLessons(site, COLUMN, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  expect(listed.value.lessons[0]).toEqual({
    videoId: vid(7),
    name: "1.7 第 7 课",
    trail: [],
    title: "1.7 第 7 课 #卡咔英语-无忧班6合1",
    pageUrl: `https://apphxnsyo2v3845.h5.xet.pomoho.com/p/course/video/${vid(7)}`,
    productId: COLUMN.courseId,
    series: {
      key: `xiaoe:apphxnsyo2v3845:${COLUMN.courseId}`,
      title: "卡咔英语-无忧班「6合1」",
      index: 1,
      total: 1,
    },
  });
});

test("a course whose shop cannot be told is refused before any request", async () => {
  const { site, calls } = shop(() => ok({ list: [], total: 0 }));
  const listed = await listXiaoeLessons(site, { ...COLUMN, appId: "study" }, () => false);
  expect(listed).toMatchObject({ ok: false, failure: { kind: "refused" } });
  expect(calls).toHaveLength(0);
});

// ---------------------------------------------------------------- 课程

const chapter = (id: string, title: string) => ({
  chapter_type: 1,
  chapter_id: id,
  chapter_title: title,
  resource_type: 0,
});
const lesson = (n: number, title: string, length = 600, type = 3) => ({
  chapter_type: 2,
  resource_id: type === 3 ? vid(n) : `i_${n}abcdef`,
  resource_title: title,
  chapter_title: title,
  resource_type: type,
  video_length: length,
});

test("a 课程 is walked chapter by chapter, depth first, every page of each level", async () => {
  const mcp = Array.from({ length: 60 }, (_, i) => lesson(100 + i, `MCP 第 ${i + 1} 节`));
  const levels: Record<string, unknown[]> = {
    "0": [
      lesson(1, "课程介绍"),
      lesson(2, "开通方式", 0, 1),
      chapter("chap_a", "MCP"),
      chapter("chap_b", "RAG"),
    ],
    chap_a: mcp,
    chap_b: [chapter("chap_c", "RAG 评测"), lesson(200, "什么是 RAG")],
    chap_c: [lesson(300, "评测指标")],
  };
  const { site, calls } = shop((_path, form) => {
    const all = levels[form.p_id ?? ""] ?? [];
    const page = Number(form.page);
    return ok({ list: all.slice((page - 1) * 50, page * 50), total: all.length });
  });
  const listed = await listXiaoeLessons(site, COURSE, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  const { lessons, skipped } = listed.value;
  expect(lessons.map((l) => l.name)).toEqual([
    "课程介绍",
    ...mcp.map((m) => m.resource_title),
    "评测指标",
    "什么是 RAG",
  ]);
  expect(skipped).toEqual({ 图文: 1 });
  expect(lessons.find((l) => l.name === "评测指标")).toMatchObject({
    trail: ["RAG", "RAG 评测"],
    title: "RAG · RAG 评测 · 评测指标 #大模型应用开发实战",
    durationMs: 600_000,
    productId: COURSE.courseId,
  });
  // The 60-lesson chapter took two pages.
  expect(calls.filter((c) => c.form.p_id === "chap_a").map((c) => c.form.page)).toEqual(["1", "2"]);
  expect(calls[0]).toMatchObject({
    path: COURSE_CATALOG,
    form: { app_id: APP, course_id: COURSE.courseId, p_id: "0", order: "asc", page_size: "50" },
  });
});

test("chapters nest at most six deep, and a chapter seen twice is walked once", async () => {
  const { site, calls } = shop((_path, form) => {
    const parent = form.p_id ?? "";
    const depth = parent === "0" ? 0 : Number(parent.slice(5));
    // Every level holds one deeper chapter, one lesson, and the top chapter again.
    return ok({
      list: [
        chapter(`chap_${depth + 1}`, `第 ${depth + 1} 层`),
        lesson(depth + 1, `课 ${depth}`),
        chapter("chap_1", "第 1 层"),
      ],
      total: 2,
    });
  });
  const listed = await listXiaoeLessons(site, COURSE, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  // Levels 0..6 are read; the chapter at depth 7 is not.
  expect(calls.map((c) => c.form.p_id)).toEqual([
    "0",
    "chap_1",
    "chap_2",
    "chap_3",
    "chap_4",
    "chap_5",
    "chap_6",
  ]);
  expect(listed.value.lessons).toHaveLength(7);
});

test("a catalogue the shop refuses or cannot be reached stops the listing", async () => {
  const refused = shop(() => ({ code: 2004, msg: "未购买 https://x.example/p?token=1" }));
  const answer = await listXiaoeLessons(refused.site, COURSE, () => false);
  expect(answer).toMatchObject({ ok: false, failure: { kind: "refused" } });
  // The shop's words are kept, an address in them is not.
  if (answer === "stopped" || answer.ok) throw new Error("expected a failure");
  expect(answer.failure.message).toContain("未购买");
  expect(answer.failure.message).not.toContain("http");

  const down = shop(() => new Error("net::ERR https://secret"));
  const lost = await listXiaoeLessons(down.site, COURSE, () => false);
  if (lost === "stopped" || lost.ok) throw new Error("expected a failure");
  expect(lost.failure.kind).toBe("unreachable");
  expect(lost.failure.message).not.toContain("secret");

  const stoppedAnswer = await listXiaoeLessons(
    shop(() => ok({ list: [] })).site,
    COURSE,
    () => true,
  );
  expect(stoppedAnswer).toBe("stopped");
});

// ---------------------------------------------------------------- tags

test("the course tag drops a leading 【…】 and everything after the first separator", () => {
  expect(xiaoeCourseTag("【实战课程】大模型应用开发实战，Agent+MCP+RAG+Skill+SpringAI")).toBe(
    "大模型应用开发实战",
  );
  expect(xiaoeCourseTag("卡咔英语-无忧班「6合1」")).toBe("卡咔英语-无忧班6合1");
  expect(xiaoeCourseTag("【新】【热】Python 入门｜零基础")).toBe("Python入门");
  // Nothing usable before the separator: the whole title is used instead.
  expect(xiaoeCourseTag("（完结）高等数学")).toBe("完结高等数学");
  expect(Array.from(xiaoeCourseTag("长".repeat(80)) ?? "")).toHaveLength(30);
  expect(xiaoeCourseTag("【2026】")).toBeNull();
  // What Verbatim reads back from a title is exactly this tag.
  const title = `第一章 · 第 1 课 #${xiaoeCourseTag("卡咔英语-无忧班「6合1」")}`;
  expect(splitHashtags(title).tags).toEqual(["#卡咔英语-无忧班6合1"]);
});

// ---------------------------------------------------------------- a lesson's audio

test("a lesson's audio is the plain MP3 on a trusted host, encrypted video or not", () => {
  const info = {
    video_info: {
      video_audio_url: mp3(1),
      video_length: 898,
      is_drm: 1,
      app_id: APP,
      patch_img_url: "https://cover-v-vod.xiaoeknow.com/x/cover.jpg",
      play_sign: "should-not-be-used",
    },
    video_urls: "should-not-be-used",
  };
  expect(parseLessonAudio(info)).toEqual({
    available: true,
    mediaUrl: mp3(1),
    durationMs: 898_000,
    coverUrl: "https://cover-v-vod.xiaoeknow.com/x/cover.jpg",
    appId: APP,
  });
  // The other shop's host.
  const other = "https://v-vod-k.xiaoeknow.com/a/b/main.mp3?sign=1&t=2";
  expect(parseLessonAudio({ video_info: { video_audio_url: other } })).toEqual({
    available: true,
    mediaUrl: other,
  });
});

test.each([
  ["no audio field", { video_info: { video_length: 10 } }],
  ["no video info", {}],
  ["an untrusted host", { video_info: { video_audio_url: "https://evil.example/a.mp3" } }],
  [
    "the encrypted stream",
    { video_info: { video_audio_url: "https://encrypt-k-vod.xet.tech/drm/v.m3u8" } },
  ],
  ["plain http", { video_info: { video_audio_url: "http://encrypt-k-vod.xet.tech/a.mp3" } }],
  ["a port", { video_info: { video_audio_url: "https://encrypt-k-vod.xet.tech:8443/a.mp3" } }],
])("a lesson with %s has no audio Verbatim takes", (_name, data) => {
  expect(parseLessonAudio(data).available).toBe(false);
});

test("lessonMediaFor asks for the lesson's details and builds the import", async () => {
  const { site, calls } = shop(() =>
    ok({ video_info: { video_audio_url: mp3(3), video_length: 182, is_drm: 1 } }),
  );
  const answer = await lessonMediaFor(site, {
    appId: APP,
    videoId: vid(3),
    productId: COURSE.courseId,
    title: "  课程介绍 +  如何答疑 ",
  });
  expect(answer).toEqual({
    ok: true,
    value: {
      available: true,
      request: {
        kind: "media",
        pageUrl: `https://${APP}.h5.xet.pomoho.com/p/course/video/${vid(3)}`,
        title: "课程介绍 + 如何答疑",
        durationMs: 182_000,
        mediaUrl: mp3(3),
      },
    },
  });
  expect(calls).toEqual([
    {
      path: LESSON_DETAIL,
      form: {
        resource_id: vid(3),
        product_id: COURSE.courseId,
        content_app_id: "",
        opr_sys: "MacIntel",
      },
      at: 0,
    },
  ]);
  // A page whose shop cannot be told asks nothing.
  const none = shop(() => ok({}));
  const unknown = await lessonMediaFor(none.site, { appId: "", videoId: vid(3), productId: "p_1" });
  expect(unknown).toMatchObject({ ok: true, value: { available: false } });
  expect(none.calls).toHaveLength(0);
});

test("the shop turning one lesson down is an answer about that lesson", async () => {
  const { site } = shop(() => ({ code: 3001, msg: "该课程需要解锁" }));
  const answer = await lessonMediaFor(site, { appId: APP, videoId: vid(1), productId: "p_1" });
  expect(answer).toEqual({ ok: true, value: { available: false, reason: "该课程需要解锁" } });
  // An answer that cannot be read is not.
  const odd = shop(() => "<html>");
  const broken = await lessonMediaFor(odd.site, { appId: APP, videoId: vid(1), productId: "p_1" });
  expect(broken).toMatchObject({ ok: false, failure: { kind: "unreachable" } });
});

// ---------------------------------------------------------------- pacing

test("requests go one at a time, catalogue pages 0.8 s apart and lesson details 1.5 s apart", async () => {
  const { site, calls, clock } = shop((path) =>
    path === LESSON_DETAIL
      ? ok({ video_info: { video_audio_url: mp3(1) } })
      : ok({ list: [], total: 0 }),
  );
  await Promise.all([
    site.columnPage(COLUMN, 1),
    site.lessonAudio({ videoId: vid(1), productId: "p_1" }),
    site.lessonAudio({ videoId: vid(2), productId: "p_1" }),
    site.catalogPage(COURSE, "0", 1),
  ]);
  expect(calls.map((c) => c.at)).toEqual([
    0,
    XIAOE_AUDIO_GAP_MS,
    2 * XIAOE_AUDIO_GAP_MS,
    2 * XIAOE_AUDIO_GAP_MS + XIAOE_CATALOG_GAP_MS,
  ]);
  // Time that passed on its own counts toward the gap.
  clock.advance(10_000);
  await site.lessonAudio({ videoId: vid(3), productId: "p_1" });
  expect(calls.at(-1)?.at).toBe(2 * XIAOE_AUDIO_GAP_MS + XIAOE_CATALOG_GAP_MS + 10_000);
});

// ---------------------------------------------------------------- runs

const lessons: XiaoeLesson[] = Array.from({ length: 6 }, (_, i) => ({
  videoId: vid(i + 1),
  name: `第 ${i + 1} 课`,
  trail: [],
  title: `第 ${i + 1} 课 #课`,
  pageUrl: `https://${APP}.h5.xet.pomoho.com/p/course/video/${vid(i + 1)}`,
  productId: COURSE.courseId,
}));

const summary = (state: VideoSummary["transcript"]["state"]) =>
  ({ id: "x", transcript: { state } }) as unknown as VideoSummary;

function verbatim(
  library: Record<string, VideoSummary["transcript"]["state"]>,
  refuse?: Result<unknown>,
) {
  const looked: string[] = [];
  const submitted: MediaRequest[] = [];
  return {
    looked,
    submitted,
    side: {
      lookup: async (pageUrl: string): Promise<Result<VideoSummary | null>> => {
        looked.push(pageUrl);
        const state = library[pageUrl];
        return { ok: true, value: state ? summary(state) : null };
      },
      submit: async (request: MediaRequest): Promise<Result<unknown>> => {
        submitted.push(request);
        return refuse && submitted.length >= 2 ? refuse : { ok: true, value: null };
      },
    },
  };
}

function audioShop(missing: Set<string> = new Set()) {
  return shop((_path, form) =>
    missing.has(form.resource_id ?? "")
      ? ok({ video_info: {} })
      : ok({
          video_info: {
            video_audio_url: mp3(Number.parseInt((form.resource_id ?? "").slice(2), 16)),
          },
        }),
  );
}

test("Verbatim is asked first: a lesson it has costs the shop no request", async () => {
  const { site, calls } = audioShop();
  const v = verbatim({
    [lessons[0]?.pageUrl ?? ""]: "ready",
    [lessons[1]?.pageUrl ?? ""]: "failed",
  });
  const memory = new Map<string, XiaoeLessonMemory>();
  const run = await runXiaoeLessons(lessons.slice(0, 3), "send", {
    site,
    verbatim: v.side,
    memory,
    stopped: () => false,
    progress: () => {},
  });
  expect(run.end).toEqual({ kind: "done" });
  expect(run.progress).toMatchObject({ total: 3, done: 3, sent: 2, skipped: 1 });
  expect(calls.map((c) => c.form.resource_id)).toEqual([vid(2), vid(3)]);
  expect(v.submitted.map((r) => r.pageUrl)).toEqual(lessons.slice(1, 3).map((l) => l.pageUrl));
  expect(v.submitted[0]).toMatchObject({ kind: "media", title: "第 2 课 #课", mediaUrl: mp3(2) });
  expect(memory.get(vid(1))).toEqual({ state: "in_library" });
  expect(memory.get(vid(3))).toEqual({ state: "sent" });
});

test("checking asks Verbatim only, never the shop", async () => {
  const { site, calls } = audioShop();
  const v = verbatim({});
  const memory = new Map<string, XiaoeLessonMemory>();
  const run = await runXiaoeLessons(lessons, "check", {
    site,
    verbatim: v.side,
    memory,
    stopped: () => false,
    progress: () => {},
  });
  expect(run.end).toEqual({ kind: "done" });
  expect(calls).toHaveLength(0);
  expect(v.submitted).toHaveLength(0);
  expect(memory.get(vid(1))).toEqual({ state: "new" });
});

test("a lesson without audio is passed over; three in a row stop the run", async () => {
  const one = audioShop(new Set([vid(2)]));
  const v1 = verbatim({});
  const memory = new Map<string, XiaoeLessonMemory>();
  const run = await runXiaoeLessons(lessons.slice(0, 4), "send", {
    site: one.site,
    verbatim: v1.side,
    memory,
    stopped: () => false,
    progress: () => {},
  });
  expect(run.end).toEqual({ kind: "done" });
  expect(run.progress).toMatchObject({ sent: 3, unsupported: 1 });
  expect(memory.get(vid(2))).toEqual({ state: "unsupported", reason: "这节课没有单独的音频" });

  // Two misses, a success, two misses: never three in a row.
  const gappy = audioShop(new Set([vid(1), vid(2), vid(4), vid(5)]));
  const ran = await runXiaoeLessons(lessons.slice(0, 5), "send", {
    site: gappy.site,
    verbatim: verbatim({}).side,
    memory: new Map(),
    stopped: () => false,
    progress: () => {},
  });
  expect(ran.end).toEqual({ kind: "done" });

  const three = audioShop(new Set([vid(1), vid(2), vid(3), vid(4)]));
  const halted = await runXiaoeLessons(lessons, "send", {
    site: three.site,
    verbatim: verbatim({}).side,
    memory: new Map(),
    stopped: () => false,
    progress: () => {},
  });
  expect(halted.end).toEqual({
    kind: "site",
    failure: { kind: "refused", message: TOO_MANY_MISSES },
  });
  expect(three.calls).toHaveLength(MAX_MISSES_IN_A_ROW);
});

test("a lesson already known to have no audio is not asked for again on this page", async () => {
  const { site, calls } = audioShop();
  const memory = new Map<string, XiaoeLessonMemory>([
    [vid(1), { state: "unsupported", reason: "x" }],
  ]);
  const v = verbatim({});
  const run = await runXiaoeLessons(lessons.slice(0, 1), "send", {
    site,
    verbatim: v.side,
    memory,
    stopped: () => false,
    progress: () => {},
  });
  expect(run.progress).toMatchObject({ unsupported: 1, done: 1 });
  expect(calls).toHaveLength(0);
  expect(v.looked).toHaveLength(0);
});

test("Verbatim's limit on waiting videos stops the run and says so", async () => {
  const { site } = audioShop();
  const v = verbatim({}, { ok: false, code: "limit_reached", message: "最多 60 个" });
  const run = await runXiaoeLessons(lessons, "send", {
    site,
    verbatim: v.side,
    memory: new Map(),
    stopped: () => false,
    progress: () => {},
  });
  expect(run.end).toEqual({ kind: "limit", message: "最多 60 个" });
  expect(run.progress.sent).toBe(1);
});

test("the shop going quiet mid-run stops it without repeating anything", async () => {
  const { site } = shop(() => new Error("net::ERR_FAILED https://secret"));
  const run = await runXiaoeLessons(lessons, "send", {
    site,
    verbatim: verbatim({}).side,
    memory: new Map(),
    stopped: () => false,
    progress: () => {},
  });
  expect(run.end).toMatchObject({ kind: "site", failure: { kind: "unreachable" } });
  expect(JSON.stringify(run.end)).not.toContain("secret");
});

test("stopping is honoured before the shop is asked and before handing over", async () => {
  let stop = false;
  const { site, calls } = shop((_path, form) => {
    stop = true;
    return ok({
      video_info: { video_audio_url: mp3(Number.parseInt((form.resource_id ?? "").slice(2), 16)) },
    });
  });
  const v = verbatim({});
  const run = await runXiaoeLessons(lessons, "send", {
    site,
    verbatim: v.side,
    memory: new Map(),
    stopped: () => stop,
    progress: () => {},
  });
  expect(run.end).toEqual({ kind: "stopped" });
  expect(calls).toHaveLength(1);
  expect(v.submitted).toHaveLength(0);
});

test("every title it makes fits the contract", async () => {
  const long = { ...COURSE, title: "课".repeat(50) };
  const { site } = shop((_path, form) =>
    form.p_id === "0"
      ? ok({ list: [chapter("chap_1", "章".repeat(150)), lesson(1, "节".repeat(150))], total: 2 })
      : ok({ list: [lesson(2, "节".repeat(150))], total: 1 }),
  );
  const listed = await listXiaoeLessons(site, long, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  for (const item of listed.value.lessons) {
    expect(Title.safeParse(item.title).success).toBe(true);
    expect(splitHashtags(item.title).tags).toEqual([`#${"课".repeat(30)}`]);
  }
});

// ---------------------------------------------------------------- 直播回放

const LIVE_APP = "apphxnsyo2v3845";
const lid = (n: number) => `l_${n.toString(16).padStart(24, "0")}`;
const playlist = (host: string, n = 1) =>
  `https://${host}/9764/x${n}/playlist_eof.m3u8?sign=s${n}&t=6adf7bae&us=u`;
const BYTE = "v-tos-k.xiaoeknow.com";
const TX = "ttv-tos.xet.tech";
const HW = "htv-tos.xet.tech";
const line = (name: string, ...entries: { url: string; cloud: string }[]) => ({
  line_name: name,
  default: false,
  line_sharpness: entries.map((e) => ({ name: "原画", type: "lookBack", default: true, ...e })),
});

test("a replay's lines go 字节, 腾讯, 华为, then any other, at most three of them", () => {
  // As the real page lists them: 腾讯, 华为, then 字节 (the page's own default).
  const data = [
    line("线路1", { url: playlist(TX), cloud: "tx" }),
    line("线路2", { url: playlist(HW), cloud: "hw" }),
    line("线路3", { url: playlist(BYTE), cloud: "byte" }),
  ];
  expect(parseLiveReplay(data)).toEqual({
    available: true,
    mediaUrl: playlist(BYTE),
    backupMediaUrls: [playlist(TX), playlist(HW)],
  });
  // An unknown cloud comes last; the same kind keeps the shop's order; only two backups.
  const more = [
    line("a", { url: playlist(BYTE, 9), cloud: "new" }),
    line("b", { url: playlist(HW, 2), cloud: "hw" }, { url: playlist(HW, 3), cloud: "hw" }),
    line("c", { url: playlist(TX, 4), cloud: "tx" }),
  ];
  expect(parseLiveReplay(more)).toEqual({
    available: true,
    mediaUrl: playlist(TX, 4),
    backupMediaUrls: [playlist(HW, 2), playlist(HW, 3)],
  });
});

test("only replay playlists on the trusted hosts are taken", () => {
  const data = [
    line(
      "x",
      { url: "https://evil.example/playlist_eof.m3u8", cloud: "byte" },
      { url: `https://${BYTE}/a/seg-1.ts`, cloud: "byte" },
      { url: `http://${BYTE}/a/playlist_eof.m3u8`, cloud: "byte" },
      { url: "not an address", cloud: "byte" },
      { url: playlist(HW), cloud: "hw" },
      { url: playlist(HW), cloud: "hw" },
    ),
  ];
  expect(parseLiveReplay(data)).toEqual({
    available: true,
    mediaUrl: playlist(HW),
    backupMediaUrls: [],
  });
  for (const nothing of [[], null, {}, [line("x")], [{ line_sharpness: "x" }]]) {
    expect(parseLiveReplay(nothing)).toEqual({ available: false, reason: NO_REPLAY });
  }
});

test("a live page asks for its replay lines with GET, as the page does, and builds the import", async () => {
  const { site, calls } = shop(() =>
    ok([
      line("线路1", { url: playlist(TX), cloud: "tx" }),
      line("线路3", { url: playlist(BYTE), cloud: "byte" }),
    ]),
  );
  const answer = await liveMediaFor(site, {
    appId: LIVE_APP,
    aliveId: lid(1),
    title: " 四六级考前专属直播4 ",
    coverUrl: "https://wechatapppro-1252524126.file.myqcloud.com/x/cover.png",
  });
  expect(answer).toEqual({
    ok: true,
    value: {
      available: true,
      request: {
        kind: "media",
        pageUrl: `https://${LIVE_APP}.h5.xet.pomoho.com/p/course/alive/${lid(1)}`,
        title: "四六级考前专属直播4",
        mediaUrl: playlist(BYTE),
        backupMediaUrls: [playlist(TX)],
        coverUrl: "https://wechatapppro-1252524126.file.myqcloud.com/x/cover.png",
      },
    },
  });
  expect(calls).toEqual([
    { path: LOOKBACK_LIST, form: { app_id: LIVE_APP, alive_id: lid(1) }, at: 0, method: "GET" },
  ]);
  // A page whose shop cannot be told asks nothing.
  const none = shop(() => ok([]));
  const unknown = await liveMediaFor(none.site, { appId: "", aliveId: lid(1) });
  expect(unknown).toMatchObject({ ok: true, value: { available: false } });
  expect(none.calls).toHaveLength(0);
});

test("a live lesson without a replay says so; an unreadable answer is not about the lesson", async () => {
  const empty = await liveMediaFor(shop(() => ok([])).site, { appId: LIVE_APP, aliveId: lid(1) });
  expect(empty).toEqual({ ok: true, value: { available: false, reason: NO_REPLAY } });
  // Without the viewer's cookies the shop answers with code -1 and no list.
  const refused = await liveMediaFor(shop(() => ({ code: -1, msg: "" })).site, {
    appId: LIVE_APP,
    aliveId: lid(1),
  });
  if (!refused.ok || refused.value.available) throw new Error("expected no replay");
  expect(refused.value.reason).toStartWith(NO_REPLAY);
  const odd = await liveMediaFor(shop(() => "<html>").site, { appId: LIVE_APP, aliveId: lid(1) });
  expect(odd).toMatchObject({ ok: false, failure: { kind: "unreachable" } });
});

test("a live lesson in the catalogue is listed by its 手机版 live address, not counted as skipped", async () => {
  const { site } = shop(() =>
    ok({
      list: [
        columnItem(1),
        { resource_id: lid(2), resource_title: "直播 2", resource_type: 4 },
        // A live entry whose id is not a live lesson's is not one.
        { resource_id: vid(3), resource_title: "直播 3", resource_type: 4 },
        columnItem(4, 1),
      ],
      total: 4,
    }),
  );
  const listed = await listXiaoeLessons(site, COLUMN, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  expect(listed.value.lessons.map((l) => [l.videoId, l.live ?? false])).toEqual([
    [vid(1), false],
    [lid(2), true],
  ]);
  expect(listed.value.lessons[1]).toMatchObject({
    pageUrl: `https://${LIVE_APP}.h5.xet.pomoho.com/p/course/alive/${lid(2)}`,
    title: "直播 2 #卡咔英语-无忧班6合1",
  });
  expect(listed.value.skipped).toEqual({ 直播: 1, 图文: 1 });
  // Video and live lessons are numbered together; what is left out takes no place.
  expect(listed.value.lessons.map((l) => [l.series?.index, l.series?.total])).toEqual([
    [1, 2],
    [2, 2],
  ]);
});

test("a run hands each lesson over with its course and place; a lesson page's own does not", async () => {
  const place = (index: number) => ({
    key: `xiaoe:${LIVE_APP}:${COLUMN.courseId}`,
    title: COLUMN.title,
    index,
    total: 2,
  });
  const live: XiaoeLesson = {
    videoId: lid(1),
    name: "直播 1",
    trail: [],
    title: "直播 1 #课",
    pageUrl: `https://${LIVE_APP}.h5.xet.pomoho.com/p/course/alive/${lid(1)}`,
    productId: COLUMN.courseId,
    live: true,
    series: place(1),
  };
  const video = { ...(lessons[0] as XiaoeLesson), series: place(2) };
  const { site } = shop((path) =>
    path === LESSON_DETAIL
      ? ok({ video_info: { video_audio_url: mp3(1) } })
      : ok([line("线路3", { url: playlist(BYTE), cloud: "byte" })]),
  );
  const v = verbatim({});
  await runXiaoeLessons([live, video], "send", {
    site,
    verbatim: v.side,
    memory: new Map(),
    stopped: () => false,
    progress: () => {},
  });
  expect(v.submitted.map((r) => r.series)).toEqual([place(1), place(2)]);
  const single = await lessonMediaFor(site, { appId: APP, videoId: vid(1), productId: "p_1" });
  if (!single.ok || !single.value.available) throw new Error("expected an import");
  expect(single.value.request.series).toBeUndefined();
});

test("a course whose id the contract would not take lists its lessons without a course", async () => {
  const long = { ...COLUMN, courseId: `p_${"a".repeat(79)}` };
  const { site } = shop(() => ok({ list: [columnItem(1)], total: 1 }));
  const listed = await listXiaoeLessons(site, long, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("expected lessons");
  expect(listed.value.lessons[0]?.videoId).toBe(vid(1));
  expect(listed.value.lessons[0]?.series).toBeUndefined();
});

test("a run takes a live lesson by its replay; one without a replay is passed over", async () => {
  const live = (n: number): XiaoeLesson => ({
    videoId: lid(n),
    name: `直播 ${n}`,
    trail: [],
    title: `直播 ${n} #课`,
    pageUrl: `https://${LIVE_APP}.h5.xet.pomoho.com/p/course/alive/${lid(n)}`,
    productId: COLUMN.courseId,
    live: true,
  });
  const { site, calls } = shop((path, form) => {
    if (path === LESSON_DETAIL) return ok({ video_info: { video_audio_url: mp3(1) } });
    return form.alive_id === lid(2)
      ? ok([])
      : ok([line("线路3", { url: playlist(BYTE), cloud: "byte" })]);
  });
  const v = verbatim({});
  const memory = new Map<string, XiaoeLessonMemory>();
  const run = await runXiaoeLessons([live(1), live(2), lessons[0] as XiaoeLesson], "send", {
    site,
    verbatim: v.side,
    memory,
    stopped: () => false,
    progress: () => {},
  });
  expect(run.end).toEqual({ kind: "done" });
  expect(calls.map((c) => [c.path, c.form.app_id ?? c.form.resource_id])).toEqual([
    [LOOKBACK_LIST, LIVE_APP],
    [LOOKBACK_LIST, LIVE_APP],
    [LESSON_DETAIL, vid(1)],
  ]);
  expect(v.submitted[0]).toMatchObject({ pageUrl: live(1).pageUrl, mediaUrl: playlist(BYTE) });
  expect(v.submitted[0]?.backupMediaUrls).toBeUndefined();
  expect(memory.get(lid(2))).toEqual({ state: "unsupported", reason: NO_REPLAY });
  expect(v.submitted[1]).toMatchObject({ mediaUrl: mp3(1) });

  // Live lessons without a replay count toward the misses in a row.
  const none = shop(() => ok([]));
  const halted = await runXiaoeLessons([live(1), live(2), live(3), live(4)], "send", {
    site: none.site,
    verbatim: verbatim({}).side,
    memory: new Map(),
    stopped: () => false,
    progress: () => {},
  });
  expect(halted.end).toMatchObject({ kind: "site", failure: { message: TOO_MANY_MISSES } });
  expect(none.calls).toHaveLength(MAX_MISSES_IN_A_ROW);
});

test("a replay's lines are asked for 1.5 s after the request before, like a lesson's details", async () => {
  const { site, calls } = shop(() => ok([]));
  await Promise.all([
    site.columnPage(COLUMN, 1),
    site.liveReplay({ appId: LIVE_APP, aliveId: lid(1) }),
    site.liveReplay({ appId: LIVE_APP, aliveId: lid(2) }),
  ]);
  expect(calls.map((c) => c.at)).toEqual([0, XIAOE_AUDIO_GAP_MS, 2 * XIAOE_AUDIO_GAP_MS]);
});
