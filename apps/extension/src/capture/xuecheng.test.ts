import { expect, test } from "bun:test";
import { Title, type VideoSummary } from "@verbatim/contract";
import { splitHashtags } from "@verbatim/core";
import { PLATFORM_MATCHES } from "../config";
import type { Result } from "../lib/api";
import {
  CATALOG_GAP_MS,
  type Course,
  coursePage,
  courseTag,
  createSite,
  isLessonVideo,
  type Lesson,
  type LessonMemory,
  LOGIN_EXPIRED,
  lessonTitle,
  listLessons,
  NOT_SIGNED_IN,
  NotSignedIn,
  parseBook,
  parseDuration,
  parseResource,
  RESOURCE_GAP_MS,
  type RunMode,
  runLessons,
  type SiteAnswer,
  type SiteTransport,
  unwrap,
  type VerbatimSide,
  XUECHENG_HOSTS,
} from "./xuecheng";

const mp4 = (n: number) =>
  `https://img.ixuecheng.cn/upload/videos/2025/03/${n.toString(16).padStart(32, "0")}.mp4`;

test("a course page is /detail with an id and type=2 on ixuecheng.cn, over https", () => {
  expect(coursePage("https://ixuecheng.cn/detail?id=1024&type=2")).toEqual({ bookId: "1024" });
  // The site's own navigation leads to its www name.
  expect(coursePage("https://www.ixuecheng.cn/detail?id=1024&type=2")).toEqual({ bookId: "1024" });
  expect(coursePage("https://img.ixuecheng.cn/detail?id=1024&type=2")).toBeNull();
  expect(coursePage("https://ixuecheng.cn/detail?type=2&id=ab_1")).toEqual({ bookId: "ab_1" });
  expect(coursePage("https://ixuecheng.cn/detail?id=1024&type=1")).toBeNull();
  expect(coursePage("https://ixuecheng.cn/detail?type=2")).toBeNull();
  expect(coursePage("https://ixuecheng.cn/list?id=1024&type=2")).toBeNull();
  expect(coursePage("http://ixuecheng.cn/detail?id=1024&type=2")).toBeNull();
  expect(coursePage("https://evil.example/detail?id=1024&type=2")).toBeNull();
  expect(coursePage("https://ixuecheng.cn.evil.example/detail?id=1024&type=2")).toBeNull();
});

test("only the lesson's plain MP4 on the site's image host counts as its video", () => {
  expect(isLessonVideo(mp4(1))).toBe(true);
  expect(
    isLessonVideo(
      "https://img.ixuecheng.cn/upload/videos/2025/03/0123456789abcdef0123456789abcdef_hd.mp4",
    ),
  ).toBe(true);
  expect(isLessonVideo(mp4(1).replace(".mp4", ".m3u8"))).toBe(false);
  expect(isLessonVideo(mp4(1).replace("https:", "http:"))).toBe(false);
  expect(isLessonVideo(mp4(1).replace("img.ixuecheng.cn", "img.ixuecheng.cn.evil.example"))).toBe(
    false,
  );
  expect(isLessonVideo(`${mp4(1)}?sign=1`)).toBe(false);
  expect(parseResource({ type: "1", videoUrl: mp4(2) })).toBe(mp4(2));
  expect(parseResource({ type: "1", videoUrl: "", isM3u8Play: "1" })).toBeNull();
  expect(parseResource(null)).toBeNull();
});

test("durations are mm:ss or h:mm:ss", () => {
  expect(parseDuration("58:14")).toBe(3_494_000);
  expect(parseDuration("1:02:03")).toBe(3_723_000);
  expect(parseDuration("75:10")).toBe(4_510_000);
  expect(parseDuration("")).toBeUndefined();
  expect(parseDuration("0:00")).toBeUndefined();
  expect(parseDuration("12:61")).toBeUndefined();
  expect(parseDuration("1:60:00")).toBeUndefined();
  expect(parseDuration("abc")).toBeUndefined();
});

test("a lesson's title is its catalogue trail, its name and the course's hashtag", () => {
  const tag = courseTag({ alias: " 四级 单词# ", courseName: "x" });
  expect(tag).toBe("四级单词");
  const title = lessonTitle(["Unit 1"], "  Lesson 1(space~noticeable) ", tag);
  expect(title).toBe("Unit 1 · Lesson 1(space~noticeable) #四级单词");
  expect(splitHashtags(title).tags).toEqual(["#四级单词"]);
  // Too long for the contract: clipped, and the tag survives.
  const long = lessonTitle(["第二部分", "01 写作篇"], "长".repeat(400), tag);
  expect(Title.safeParse(long).success).toBe(true);
  expect(long.length).toBe(200);
  expect(long.endsWith("… #四级单词")).toBe(true);
  expect(lessonTitle([], "", null)).toBe("学丞课程");
});

test("the course tag falls back to the name and is left out when nothing usable is left", () => {
  expect(courseTag({ alias: "2026", courseName: "四级专项" })).toBe("四级专项");
  expect(courseTag({ alias: "（）", courseName: "" })).toBeNull();
});

test("the site's envelope: 100 is success, 9403 an expired login, anything else a refusal", () => {
  expect(unwrap({ success: true, errorCode: 100, data: [1] })).toEqual({ ok: true, value: [1] });
  expect(unwrap({ errorCode: "100", data: null })).toEqual({ ok: true, value: null });
  const expired = unwrap({ success: false, errorCode: 9403, errorMsg: "登录失效" });
  expect(expired).toEqual({ ok: false, failure: { kind: "login", message: LOGIN_EXPIRED } });
  const refused = unwrap({ errorCode: 9992, errorMsg: "参数缺失，或者请求不合法" });
  expect(refused.ok).toBe(false);
  if (!refused.ok) {
    expect(refused.failure.kind).toBe("refused");
    expect(refused.failure.message).toContain("参数缺失");
  }
  expect(unwrap("<html>")).toMatchObject({ ok: false, failure: { kind: "unreachable" } });
});

test("a book's courses and nodes are read with ids as strings and titles trimmed", () => {
  const book = parseBook({
    bookId: 77,
    bookName: " CET-4 ",
    isOwn: "1",
    videoCount: 3,
    courses: [
      {
        courseId: 5,
        alias: "四级单词",
        courseName: "单词",
        videoCount: 2,
        videos: [
          { id: 9, title: "  Unit 1", type: "1", videoDuration: "", path: "p" },
          { title: "no id" },
        ],
      },
      { alias: "no id" },
    ],
  });
  expect(book).toEqual({
    bookId: "77",
    bookName: "CET-4",
    owned: true,
    videoCount: 3,
    courses: [
      {
        courseId: "5",
        alias: "四级单词",
        courseName: "单词",
        videoCount: 2,
        videos: [{ id: "9", title: "Unit 1", type: "1", videoDuration: "", path: "p" }],
      },
    ],
  });
  expect(parseBook({ bookName: "x" })).toBeNull();
});

// ---------------------------------------------------------------- the site's requests

function fakeClock() {
  let now = 1_000_000;
  const slept: number[] = [];
  return {
    slept,
    pace: {
      now: () => now,
      sleep: async (ms: number) => {
        slept.push(ms);
        now += ms;
      },
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("the site is asked one request at a time, spaced out by what is asked", async () => {
  const clock = fakeClock();
  let running = 0;
  let most = 0;
  const seen: { method: string; path: string; params: Record<string, string> }[] = [];
  const transport: SiteTransport = async (request) => {
    seen.push(request);
    running += 1;
    most = Math.max(most, running);
    await Promise.resolve();
    clock.advance(100);
    running -= 1;
    return {
      errorCode: 100,
      data: request.path === "/course/toResource" ? { videoUrl: mp4(1) } : [],
    };
  };
  const site = createSite(transport, clock.pace);
  const place = { id: "n1", path: "a/b", bookId: "77", courseId: "5" };
  const answers = await Promise.all([
    site.children(place),
    site.lessonVideo(place),
    site.children(place),
  ]);
  expect(answers.map((a) => a.ok)).toEqual([true, true, true]);
  expect(most).toBe(1);
  // The first goes at once; then the gap before each, counted from the end of the one before.
  expect(clock.slept).toEqual([RESOURCE_GAP_MS, CATALOG_GAP_MS]);
  expect(seen[0]).toEqual({
    method: "GET",
    path: "/book/getCatalogDetail",
    params: { path: "a/b", bookId: "77", courseId: "5", catalogId: "n1" },
  });
  expect(seen[1]).toEqual({
    method: "POST",
    path: "/course/toResource",
    params: { path: "a/b", bookId: "77", courseId: "5", resourceId: "n1" },
  });
});

test("no token in the page asks to sign in; a failed request never repeats its error text", async () => {
  const clock = fakeClock();
  const place = { id: "n1", path: "", bookId: "77", courseId: "5" };
  const signedOut = createSite(async () => {
    throw new NotSignedIn();
  }, clock.pace);
  expect(await signedOut.lessonVideo(place)).toEqual({
    ok: false,
    failure: { kind: "login", message: NOT_SIGNED_IN },
  });
  const broken = createSite(async () => {
    throw new Error("Bearer secret-token failed");
  }, clock.pace);
  const answer = await broken.book("77");
  expect(answer.ok).toBe(false);
  expect(JSON.stringify(answer)).not.toContain("secret-token");
});

// ---------------------------------------------------------------- lessons

const node = (id: string, title: string, type = "3", videoDuration = "10:00") => ({
  id,
  title,
  type,
  videoDuration,
  path: `path-${id}`,
});

const course: Course = {
  courseId: "5",
  alias: "四级专项",
  courseName: "四级专项",
  videoCount: 4,
  videos: [node("a", "导学"), node("p1", "第二部分", "1", ""), node("z", "结课")],
};

const children: Record<string, ReturnType<typeof node>[]> = {
  p1: [node("w", " 01 写作篇", "2", ""), node("b", "听力 1")],
  w: [node("c", "写作 1", "3", "1:02:03")],
};

test("lessons are listed depth first, each with the catalogue trail above it", async () => {
  const asked: string[] = [];
  const site = {
    children: async (where: { id: string; path: string }): Promise<SiteAnswer<never[]>> => {
      asked.push(`${where.id}@${where.path}`);
      return { ok: true, value: (children[where.id] ?? []) as never[] };
    },
  };
  const listed = await listLessons(site, "77", course, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("not listed");
  expect(listed.value.map((l) => l.id)).toEqual(["a", "c", "b", "z"]);
  expect(asked).toEqual(["p1@path-p1", "w@path-w"]);
  const writing = listed.value[1];
  expect(writing?.trail).toEqual(["第二部分", "01 写作篇"]);
  expect(writing?.title).toBe("第二部分 · 01 写作篇 · 写作 1 #四级专项");
  expect(writing?.durationMs).toBe(3_723_000);
  expect(writing).toMatchObject({ bookId: "77", courseId: "5", path: "path-c" });
  // Each lesson's place among all the sub-course lists, in catalogue order.
  expect(listed.value.map((l) => l.series)).toEqual(
    [1, 2, 3, 4].map((index) => ({ key: "xuecheng:77:5", title: "四级专项", index, total: 4 })),
  );
});

test("a sub-course is named by its alias, else its name; an id the contract would not take, not at all", async () => {
  const site = { children: async () => ({ ok: true as const, value: [] }) };
  const named = await listLessons(
    site,
    "77",
    { ...course, alias: "", courseName: " 四级 单词 " },
    () => false,
  );
  if (named === "stopped" || !named.ok) throw new Error("not listed");
  expect(named.value[0]?.series).toMatchObject({ title: "四级 单词" });
  const aliased = await listLessons(site, "77", { ...course, alias: "专项" }, () => false);
  if (aliased === "stopped" || !aliased.ok) throw new Error("not listed");
  expect(aliased.value[0]?.series).toMatchObject({ title: "专项" });
  const odd = await listLessons(site, "77", { ...course, courseId: "5/6" }, () => false);
  if (odd === "stopped" || !odd.ok) throw new Error("not listed");
  expect(odd.value.map((l) => l.id)).toEqual(["a", "z"]);
  expect(odd.value[0]?.series).toBeUndefined();
});

test("listing stops when asked to, and at the site's first refusal", async () => {
  const stopped = await listLessons(
    { children: async () => ({ ok: true, value: [] }) },
    "77",
    course,
    () => true,
  );
  expect(stopped).toBe("stopped");
  const failure = { kind: "login" as const, message: LOGIN_EXPIRED };
  const refused = await listLessons(
    { children: async () => ({ ok: false, failure }) },
    "77",
    course,
    () => false,
  );
  expect(refused).toEqual({ ok: false, failure });
});

// ---------------------------------------------------------------- handing lessons over

const lesson = (id: string, durationMs?: number): Lesson => ({
  id,
  path: "",
  bookId: "77",
  courseId: "5",
  name: id,
  trail: [],
  title: `${id} #四级单词`,
  ...(durationMs === undefined ? {} : { durationMs }),
});

const summary = (state: "ready" | "failed"): VideoSummary =>
  ({
    id: "v",
    title: "t",
    platform: "xuecheng",
    sourceUrl: mp4(1),
    durationMs: null,
    createdAt: "2026-10-14T08:00:00.000Z",
    transcriptRevision: null,
    transcript:
      state === "ready"
        ? { state: "ready" }
        : { state: "failed", error: { code: "download_failed", detail: null } },
    notes: { state: "waiting" },
    coverUrl: null,
  }) as VideoSummary;

/**
 * A run over lessons whose videos are `videos` (null: none the server can take), with Verbatim
 * holding `library` and answering submits from `submits` in turn (success when it runs out).
 */
function harness(options: {
  videos: Record<string, string | null>;
  library?: Record<string, VideoSummary>;
  submits?: Result<unknown>[];
  stopAfter?: number;
  siteFails?: string;
}) {
  const asked: string[] = [];
  const sent: unknown[] = [];
  const memory = new Map<string, LessonMemory>();
  let calls = 0;
  const site = {
    lessonVideo: async (where: { id: string }): Promise<SiteAnswer<string | null>> => {
      asked.push(where.id);
      if (where.id === options.siteFails) {
        return { ok: false, failure: { kind: "login", message: LOGIN_EXPIRED } };
      }
      return { ok: true, value: options.videos[where.id] ?? null };
    },
  };
  const verbatim: VerbatimSide = {
    lookup: async (pageUrl) => ({ ok: true, value: options.library?.[pageUrl] ?? null }),
    submit: async (request) => {
      sent.push(request);
      calls += 1;
      return options.submits?.shift() ?? { ok: true, value: null };
    },
  };
  const run = (lessons: Lesson[], mode: RunMode) =>
    runLessons(lessons, mode, {
      site,
      verbatim,
      memory,
      stopped: () => options.stopAfter !== undefined && calls >= options.stopAfter,
      progress: () => undefined,
    });
  return { asked, sent, memory, run };
}

test("sending skips what Verbatim has, leaves out what the site offers no MP4 for, sends the rest", async () => {
  const h = harness({
    videos: { a: mp4(1), b: mp4(2), c: null, d: mp4(4) },
    library: { [mp4(1)]: summary("ready"), [mp4(4)]: summary("failed") },
  });
  const result = await h.run([lesson("a"), lesson("b", 60_000), lesson("c"), lesson("d")], "send");
  expect(result.end).toEqual({ kind: "done" });
  expect(result.progress).toMatchObject({ total: 4, done: 4, sent: 2, skipped: 1, unsupported: 1 });
  // A video whose transcript failed is handed over again.
  expect(h.sent).toEqual([
    { kind: "link", pageUrl: mp4(2), title: "b #四级单词", durationMs: 60_000 },
    { kind: "link", pageUrl: mp4(4), title: "d #四级单词" },
  ]);
  expect(h.memory.get("b")?.state).toBe("sent");
  expect(h.memory.get("c")?.state).toBe("unsupported");
});

test("a lesson goes with the sub-course it was listed under", async () => {
  const h = harness({ videos: { a: mp4(1) } });
  const series = { key: "xuecheng:77:5", title: "四级单词", index: 3, total: 9 };
  await h.run([{ ...lesson("a"), series }], "send");
  expect(h.sent).toEqual([{ kind: "link", pageUrl: mp4(1), title: "a #四级单词", series }]);
});

test("looking lessons up sends nothing, and a send after it asks the site nothing again", async () => {
  const h = harness({ videos: { a: mp4(1), b: mp4(2) }, library: { [mp4(1)]: summary("ready") } });
  const check = await h.run([lesson("a"), lesson("b")], "check");
  expect(check.end).toEqual({ kind: "done" });
  expect(h.sent).toEqual([]);
  expect(h.memory.get("a")?.state).toBe("in_library");
  expect(h.memory.get("b")?.state).toBe("new");
  const send = await h.run([lesson("a"), lesson("b")], "send");
  expect(send.progress).toMatchObject({ sent: 1, skipped: 1 });
  expect(h.asked).toEqual(["a", "b"]);
});

test("Verbatim's limit stops the run where it is, saying so", async () => {
  const h = harness({
    videos: { a: mp4(1), b: mp4(2), c: mp4(3) },
    submits: [
      { ok: true, value: null },
      { ok: false, message: "同时最多 3 个视频在等", code: "limit_reached" },
    ],
  });
  const result = await h.run([lesson("a"), lesson("b"), lesson("c")], "send");
  expect(result.end).toEqual({ kind: "limit", message: "同时最多 3 个视频在等" });
  expect(result.progress.sent).toBe(1);
  expect(h.sent).toHaveLength(2);
  expect(h.asked).toEqual(["a", "b"]);
  expect(h.memory.get("b")?.state).toBe("new");
});

test("an expired site login stops the run before anything more is asked", async () => {
  const h = harness({ videos: { a: mp4(1), c: mp4(3) }, siteFails: "b" });
  const result = await h.run([lesson("a"), lesson("b"), lesson("c")], "send");
  expect(result.end).toEqual({ kind: "site", failure: { kind: "login", message: LOGIN_EXPIRED } });
  expect(h.asked).toEqual(["a", "b"]);
  expect(h.sent).toHaveLength(1);
});

test("stop takes effect before the next lesson", async () => {
  const h = harness({ videos: { a: mp4(1), b: mp4(2) }, stopAfter: 1 });
  const result = await h.run([lesson("a"), lesson("b")], "send");
  expect(result.end).toEqual({ kind: "stopped" });
  expect(h.sent).toHaveLength(1);
  expect(h.asked).toEqual(["a"]);
});

test("any other refusal from Verbatim stops the run with its message", async () => {
  const h = harness({
    videos: { a: mp4(1), b: mp4(2) },
    submits: [{ ok: false, message: "令牌无效", code: "unauthorized" }],
  });
  const result = await h.run([lesson("a"), lesson("b")], "send");
  expect(result.end).toEqual({ kind: "verbatim", message: "令牌无效", unauthorized: true });
  expect(h.asked).toEqual(["a"]);
});

test("the content script runs on every name a course page may be on", () => {
  for (const host of XUECHENG_HOSTS) {
    expect(PLATFORM_MATCHES.xuecheng).toContain(`https://${host}/*`);
  }
});
