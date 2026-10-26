import { expect, test } from "bun:test";
import { communityTransport, xiaoeCommunitySource } from "../content/course-sources";
import {
  COLUMN_ITEMS,
  COURSE_CATALOG,
  createXiaoeSite,
  LESSON_DETAIL,
  LOOKBACK_LIST,
  lessonMedia,
} from "./xiaoe";
import {
  COMMUNITY_COURSES,
  communityRequest,
  LIVE_ELSEWHERE,
  listCommunityCourses,
  listCommunityLessons,
} from "./xiaoe-community";

const APP = "apphxnsyo2v3845";
const CIRCLE = "c_66027719387ce_Ns54h47k5757";
const IDS = { appId: APP, communityId: CIRCLE };
const COURSE = "course_2eDYt6IXLyFf4DKDBkfa8dVdH7r";
const ORIGIN = "https://quanzi.xiaoe-tech.com";
const MP3 = "https://encrypt-k-vod.xet.tech/9764/b939/v.f1010.mp3?sign=s&t=6adf7bae";
const vid = (n: number) => `v_698c6c02e4b0694c34da${String(n).padStart(4, "0")}`;

test("a catalogue page goes to the 圈子's prefixed path as JSON bizData, with the shop and the 圈子", () => {
  const request = communityRequest(IDS, COURSE_CATALOG, {
    app_id: APP,
    resource_id: "",
    course_id: COURSE,
    p_id: "0",
    order: "asc",
    page: "2",
    page_size: "50",
    sub_course_id: "",
    is_display_auth_sections: "0",
  });
  expect(request).toEqual({
    method: "POST",
    url: `${ORIGIN}/xe.community.community/xe.course.business.avoidlogin.e_course.resource_catalog_list.get/1.0.0`,
    headers: { "Content-Type": "application/json", app_id: APP, agent_type: "pc" },
    body: JSON.stringify({
      bizData: {
        app_id: APP,
        course_id: COURSE,
        order: "asc",
        p_id: 0,
        page: 2,
        page_size: 50,
        sub_course_id: "",
        is_display_auth_sections: 0,
        community_id: CIRCLE,
      },
    }),
  });
  // A chapter is asked for by its id, as text.
  const chapter = communityRequest(IDS, COURSE_CATALOG, { course_id: COURSE, p_id: "chap_1" });
  expect(JSON.parse(chapter?.body ?? "{}").bizData.p_id).toBe("chap_1");
});

test("a lesson's details go to the prefixed shop path, with the shop and the 圈子 in bizData", () => {
  const request = communityRequest(IDS, LESSON_DETAIL, {
    resource_id: vid(1),
    product_id: COURSE,
    content_app_id: "",
    opr_sys: "MacIntel",
  });
  expect(request?.url).toBe(
    `${ORIGIN}/xe.community.community/xe.course.business.video.detail_info.get/2.0.0`,
  );
  expect(request?.headers).toEqual({
    "Content-Type": "application/json",
    app_id: APP,
    agent_type: "pc",
  });
  expect(JSON.parse(request?.body ?? "{}")).toEqual({
    bizData: {
      app_id: APP,
      resource_id: vid(1),
      product_id: COURSE,
      content_app_id: "",
      opr_sys: "MacIntel",
      community_id: CIRCLE,
    },
  });
});

test("the course list is a GET on the 圈子 with the shop in its headers; nothing else is mapped", () => {
  const list = communityRequest(
    IDS,
    COMMUNITY_COURSES,
    { page: "1", community_id: "c_someoneelse123" },
    "GET",
  );
  expect(list?.method).toBe("GET");
  expect(list?.body).toBeUndefined();
  const url = new URL(list?.url ?? "");
  expect(url.origin + url.pathname).toBe(`${ORIGIN}/xe.community.course/pc/list`);
  // The 圈子 asked about is always the tab's own.
  expect(url.searchParams.get("community_id")).toBe(CIRCLE);
  expect(list?.headers).toEqual({ app_id: APP, login_app_id: APP, "agent-type": "pc" });
  // What the 圈子 never asks for, and a request with a bad shop or 圈子 id.
  expect(communityRequest(IDS, COLUMN_ITEMS, {})).toBeNull();
  expect(communityRequest(IDS, LOOKBACK_LIST, {}, "GET")).toBeNull();
  expect(communityRequest(IDS, LESSON_DETAIL, {}, "GET")).toBeNull();
  expect(communityRequest({ ...IDS, appId: "quanzi" }, LESSON_DETAIL, {})).toBeNull();
  expect(communityRequest({ ...IDS, communityId: "../x" }, LESSON_DETAIL, {})).toBeNull();
});

test("the transport only sends from the 圈子's page, with its cookies, never following a redirect", async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  let origin = ORIGIN;
  const transport = communityTransport(IDS, {
    origin: () => origin,
    fetch: async (url, init) => {
      sent.push({ url, init });
      return new Response(JSON.stringify({ code: 0, data: {} }));
    },
  });
  await transport(LESSON_DETAIL, { resource_id: vid(1), product_id: COURSE });
  expect(sent[0]?.init).toMatchObject({ credentials: "same-origin", redirect: "error" });
  await expect(transport(LOOKBACK_LIST, {}, "GET")).rejects.toThrow();
  origin = "https://apphxnsyo2v3845.pc.xiaoe-tech.com";
  await expect(transport(LESSON_DETAIL, { resource_id: vid(1) })).rejects.toThrow();
  expect(sent).toHaveLength(1);
});

// ---------------------------------------------------------------- the whole way, on a fake 圈子

const ok = (data: unknown) => ({ code: 0, msg: "success", data });
const chapter = (id: string, title: string) => ({
  chapter_type: 1,
  chapter_id: id,
  chapter_title: title,
});
const lesson = (id: string, title: string, type = 3) => ({
  chapter_type: 2,
  resource_id: id,
  resource_title: title,
  resource_type: type,
  video_length: 600,
});

/** A 圈子 answering the way the real one did, through the real site and transport. */
function circle(courses: unknown[]) {
  const sent: { url: string; body: unknown }[] = [];
  let now = 0;
  const pace = {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
  };
  const transport = communityTransport(IDS, {
    origin: () => ORIGIN,
    fetch: async (url, init) => {
      const body = init.body ? JSON.parse(String(init.body)).bizData : undefined;
      sent.push({ url, body });
      const path = new URL(url).pathname;
      let answer: unknown = { code: 5, msg: "请求来源端标识错误" };
      if (path === "/xe.community.course/pc/list") answer = ok({ list: courses });
      else if (path.endsWith("resource_catalog_list.get/1.0.0")) {
        answer =
          body.p_id === 0
            ? ok({
                list: [chapter("chap_1", "第一章"), chapter("chap_2", "专属直播回放")],
                total: 2,
              })
            : body.p_id === "chap_1"
              ? ok({ list: [lesson(vid(1), "开学"), lesson(vid(2), "图文", 1)], total: 2 })
              : ok({
                  list: [lesson(vid(3), "回放一"), lesson("l_692d35fee4b0694ca14f0eed", "直播", 4)],
                  total: 2,
                });
      } else if (path.endsWith("detail_info.get/2.0.0")) {
        answer = ok({ video_info: { video_audio_url: MP3, video_length: 601 } });
      }
      return new Response(JSON.stringify(answer));
    },
  });
  return { site: createXiaoeSite(transport, pace), sent };
}

test("courses, a course's catalogue and a lesson's audio, the whole way through the 圈子", async () => {
  const { site, sent } = circle([
    { course_id: COURSE, title: "卡咔英语无忧班" },
    { course_id: "p_6602765ae4b0694cfcd84192", title: "专栏" },
  ]);
  const courses = await listCommunityCourses(site, IDS, () => false);
  expect(courses).toEqual({
    ok: true,
    value: { courses: [{ courseId: COURSE, title: "卡咔英语无忧班" }], others: 1 },
  });
  const listed = await listCommunityLessons(
    site,
    APP,
    { courseId: COURSE, title: "卡咔英语无忧班" },
    () => false,
  );
  if (listed === "stopped" || !listed.ok) throw new Error("not listed");
  const lessons = listed.value.lessons;
  expect(lessons.map((l) => [l.videoId, l.trail, l.live ?? false])).toEqual([
    [vid(1), ["第一章"], false],
    [vid(3), ["专属直播回放"], false],
    ["l_692d35fee4b0694ca14f0eed", ["专属直播回放"], true],
  ]);
  const first = lessons[0];
  if (!first) throw new Error("no lesson");
  // Same lesson address and course key as from the shop's course page.
  expect(first.pageUrl).toBe(`https://${APP}.h5.xet.pomoho.com/p/course/video/${vid(1)}`);
  expect(first.series?.key).toBe(`xiaoe:${APP}:${COURSE}`);
  const media = await lessonMedia(site, first);
  expect(media).toMatchObject({ ok: true, value: { available: true, request: { mediaUrl: MP3 } } });
  // Every request went to the 圈子, the shop's ones with the 圈子 named.
  expect(sent.every((r) => r.url.startsWith(`${ORIGIN}/`))).toBe(true);
  expect(
    sent
      .filter((r) => r.body)
      .every((r) => (r.body as { community_id: string }).community_id === CIRCLE),
  ).toBe(true);
});

test("a 圈子's live lessons are passed over without asking anyone, and its other kinds are only counted", async () => {
  const { site, sent } = circle([{ course_id: COURSE, title: "卡咔英语无忧班" }]);
  const submitted: string[] = [];
  const source = xiaoeCommunitySource(
    IDS,
    {
      lookup: async () => ({ ok: true, value: null }),
      submit: async (request) => {
        submitted.push(request.pageUrl);
        return { ok: true, value: null };
      },
    },
    { site, courses: (stopped) => listCommunityCourses(site, IDS, stopped) },
  );
  const loaded = await source.load(() => false);
  if (loaded === "stopped" || !loaded.ok) throw new Error("not loaded");
  // One course: shown as on the shop's course page, by chapter.
  expect(loaded.value.title).toBe("卡咔英语无忧班");
  expect(loaded.value.groups.map((g) => g.name)).toEqual(["第一章", "专属直播回放"]);
  const live = "l_692d35fee4b0694ca14f0eed";
  expect(source.memory.get(live)).toEqual({ state: "unsupported", reason: LIVE_ELSEWHERE });
  const all = loaded.value.groups.flatMap((g) => g.lessons ?? []);
  const before = sent.length;
  const result = await source.run(all, "send", { stopped: () => false, progress: () => undefined });
  expect(result.end).toEqual({ kind: "done" });
  expect(result.progress).toMatchObject({ sent: 2, unsupported: 1 });
  expect(submitted).toHaveLength(2);
  // Two lessons' details, and nothing for the live one.
  expect(sent.length - before).toBe(2);
});

test("several courses are each a group, listed when opened, sent whole", async () => {
  const other = "course_9xYz8wVu7tSr6qPo5nMl4kJi3hG";
  const { site } = circle([
    { course_id: COURSE, title: "卡咔英语无忧班" },
    { course_id: other, title: "口语课" },
  ]);
  const source = xiaoeCommunitySource(
    IDS,
    {
      lookup: async () => ({ ok: true, value: null }),
      submit: async () => ({ ok: true, value: null }),
    },
    { site, courses: (stopped) => listCommunityCourses(site, IDS, stopped) },
  );
  const loaded = await source.load(() => false);
  if (loaded === "stopped" || !loaded.ok) throw new Error("not loaded");
  expect(loaded.value.groups.map((g) => [g.id, g.lessons])).toEqual([
    [COURSE, null],
    [other, null],
  ]);
  expect(loaded.value.actions).toEqual({ group: "转录整门课", whole: null });
  const group = loaded.value.groups[1];
  if (!group) throw new Error("no group");
  const listed = await source.list(group, () => false);
  if (listed === "stopped" || !listed.ok) throw new Error("not listed");
  expect(listed.value[0]?.series?.key).toBe(`xiaoe:${APP}:${other}`);
});
