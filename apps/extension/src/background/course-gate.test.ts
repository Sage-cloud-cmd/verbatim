import { expect, test } from "bun:test";
import { type CourseTab, courseLesson, courseRequest, courseTabOf } from "./course-gate";

const SHOP: CourseTab = {
  site: "xiaoe",
  appId: "appezrn4igg1968",
  courseId: "p_68a2b1c3e4b0694c34da0001",
  courseUrl:
    "https://appezrn4igg1968.pc.xiaoe-tech.com/p/t_pc/course_pc_detail/column/p_68a2b1c3e4b0694c34da0001",
};
const BOOK: CourseTab = {
  site: "xuecheng",
  bookId: "77",
  courseUrl: "https://ixuecheng.cn/detail?id=77&type=2",
};
const LESSON =
  "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6c02e4b0694c34dae2f9";
const MP3 = "https://encrypt-k-vod.xet.tech/9764/b939/v.f1010.mp3?sign=s&t=6adf7bae";
const XC_MP4 = `https://img.ixuecheng.cn/upload/videos/2026/09/${"0".repeat(32)}.mp4`;

const LIVE = "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/alive/l_692d35fee4b0694ca14f0eed";
const replay = (host: string) => `https://${host}/9764/x/playlist_eof.m3u8?sign=s&t=6adf7bae&us=u`;
const BYTE = replay("v-tos-k.xiaoeknow.com");
const LINES = [replay("ttv-tos.xet.tech"), replay("htv-tos.xet.tech")];

const media = (pageUrl: string, mediaUrl = MP3, backupMediaUrls?: string[]) => ({
  kind: "media",
  pageUrl,
  title: "什么是MCP",
  mediaUrl,
  ...(backupMediaUrls ? { backupMediaUrls } : {}),
});

test("a 小鹅通 course tab hands over its own shop's lessons, with their MP3", () => {
  expect(courseLesson(SHOP, LESSON)).toBe(true);
  expect(courseRequest(SHOP, media(LESSON))).toMatchObject({ kind: "media", pageUrl: LESSON });
});

test("a 小鹅通 course tab cannot speak for another shop, another page or another kind of import", () => {
  const otherShop = LESSON.replace("appezrn4igg1968", "apphxnsyo2v3845");
  expect(courseLesson(SHOP, otherShop)).toBe(false);
  expect(courseRequest(SHOP, media(otherShop))).toBeNull();
  // Any address but the stable one, and anything that is not a lesson page.
  expect(courseLesson(SHOP, `${LESSON}?x=1`)).toBe(false);
  expect(courseLesson(SHOP, LESSON.replace("h5.xet.pomoho.com", "pc.xiaoe-tech.com"))).toBe(false);
  expect(courseLesson(SHOP, "https://www.bilibili.com/video/BV1xx411c7mD")).toBe(false);
  // The audio must be on a host 小鹅通 serves it from.
  expect(courseRequest(SHOP, media(LESSON, "https://evil.example/v.mp3"))).toBeNull();
  expect(
    courseRequest(SHOP, media(LESSON, "https://encrypt-k-vod.xet.tech/drm/v.m3u8")),
  ).toBeNull();
  // A link would have the server fetch a page that needs the viewer's login.
  expect(courseRequest(SHOP, { kind: "link", pageUrl: LESSON })).toBeNull();
});

test("a 小鹅通 course tab hands over its shop's live lessons with their replay playlists", () => {
  expect(courseLesson(SHOP, LIVE)).toBe(true);
  expect(courseRequest(SHOP, media(LIVE, BYTE, LINES))).toMatchObject({
    pageUrl: LIVE,
    mediaUrl: BYTE,
    backupMediaUrls: LINES,
  });
  expect(courseRequest(SHOP, media(LIVE, BYTE))).toMatchObject({ mediaUrl: BYTE });
  expect(courseLesson(SHOP, LIVE.replace("appezrn4igg1968", "apphxnsyo2v3845"))).toBe(false);
});

test("the two kinds of 小鹅通 lesson never take each other's addresses", () => {
  // A live lesson with an MP3, a video lesson with a playlist or with backups.
  expect(courseRequest(SHOP, media(LIVE, MP3))).toBeNull();
  expect(courseRequest(SHOP, media(LIVE, BYTE, [MP3]))).toBeNull();
  expect(courseRequest(SHOP, media(LESSON, BYTE))).toBeNull();
  expect(courseRequest(SHOP, media(LESSON, MP3, [MP3]))).toBeNull();
  // Every line must be on a replay host, as a playlist.
  expect(courseRequest(SHOP, media(LIVE, BYTE, ["https://evil.example/p.m3u8"]))).toBeNull();
  expect(
    courseRequest(SHOP, media(LIVE, replay("v-tos-k.xiaoeknow.com").replace(".m3u8", ".ts"))),
  ).toBeNull();
  // A video id under the live path, and a live id under the video path, are no lessons.
  expect(courseLesson(SHOP, LESSON.replace("/video/", "/alive/"))).toBe(false);
  expect(courseLesson(SHOP, LIVE.replace("/alive/", "/video/"))).toBe(false);
});

test("a 学丞 course tab hands over its lesson MP4 as a link, and nothing of 小鹅通's", () => {
  const tab = BOOK;
  expect(courseRequest(tab, { kind: "link", pageUrl: XC_MP4 })).toMatchObject({ kind: "link" });
  expect(courseRequest(tab, media(XC_MP4))).toBeNull();
  expect(courseLesson(tab, LESSON)).toBe(false);
});

// ---------------------------------------------------------------- the course a lesson comes from

const series = (key: string, index = 3, total: number | null = 12) => ({
  key,
  title: "AI 大模型实战",
  index,
  ...(total === null ? {} : { total }),
  url: "https://evil.example/course",
});

test("a tab's course is read from its own address, and named by the course page's address", () => {
  expect(courseTabOf(`${SHOP.courseUrl}?type=2&entry=1#top`, () => null)).toEqual(SHOP);
  expect(courseTabOf("https://ixuecheng.cn/detail?type=2&id=77&from=home")).toEqual(BOOK);
  // The same course on the site's www name is the same course, by the same address.
  expect(courseTabOf("https://www.ixuecheng.cn/detail?type=2&id=77")).toEqual(BOOK);
  expect(courseTabOf(LESSON)).toBeNull();
});

test("a lesson keeps the course it names only when that is the tab's course, at the tab's address", () => {
  const own = "xiaoe:appezrn4igg1968:p_68a2b1c3e4b0694c34da0001";
  const sent = courseRequest(SHOP, { ...media(LESSON), series: series(own) });
  expect(sent && "series" in sent ? sent.series : null).toEqual({
    key: own,
    title: "AI 大模型实战",
    index: 3,
    total: 12,
    url: SHOP.courseUrl,
  });
  const xc = courseRequest(BOOK, {
    kind: "link",
    pageUrl: XC_MP4,
    series: series("xuecheng:77:5", 1, null),
  });
  expect(xc && "series" in xc ? xc.series : null).toEqual({
    key: "xuecheng:77:5",
    title: "AI 大模型实战",
    index: 1,
    url: BOOK.courseUrl,
  });
});

test("another shop's, course's, book's or site's key is dropped, and the lesson still goes", () => {
  for (const key of [
    "xiaoe:apphxnsyo2v3845:p_68a2b1c3e4b0694c34da0001",
    "xiaoe:appezrn4igg1968:p_68a2b1c3e4b0694c34da0002",
    "xuecheng:appezrn4igg1968:p_68a2b1c3e4b0694c34da0001",
  ]) {
    const sent = courseRequest(SHOP, { ...media(LESSON), series: series(key) });
    expect(sent).toMatchObject({ kind: "media", pageUrl: LESSON });
    expect(sent && "series" in sent).toBe(false);
  }
  for (const key of ["xuecheng:7:5", "xuecheng:777:5", "xiaoe:77:5"]) {
    const sent = courseRequest(BOOK, { kind: "link", pageUrl: XC_MP4, series: series(key) });
    expect(sent).toMatchObject({ kind: "link", pageUrl: XC_MP4 });
    expect(sent && "series" in sent).toBe(false);
  }
  // Not the contract's shape, or a place past the total: dropped, not the lesson.
  const own = "xiaoe:appezrn4igg1968:p_68a2b1c3e4b0694c34da0001";
  for (const bad of [series(own, 13, 12), { ...series(own), key: `${own}:x` }, "x"]) {
    const sent = courseRequest(SHOP, { ...media(LESSON), series: bad });
    expect(sent).toMatchObject({ kind: "media" });
    expect(sent && "series" in sent).toBe(false);
  }
});

// ---------------------------------------------------------------- a 小鹅通 圈子

const FEED =
  "https://quanzi.xiaoe-tech.com/c_66027719387ce_Ns54h47k5757/feed_list?app_id=appezrn4igg1968";
const CIRCLE: CourseTab = {
  site: "community",
  appId: "appezrn4igg1968",
  communityId: "c_66027719387ce_Ns54h47k5757",
  courseUrl: FEED,
};
const CIRCLE_COURSE = "xiaoe:appezrn4igg1968:course_2eDYt6IXLyFf4DKDBkfa8dVdH7r";

test("a 圈子 tab is its shop's, by the `app_id` in its address, at the 圈子's address", () => {
  expect(courseTabOf(`${FEED}&tab=course#x`)).toEqual(CIRCLE);
  expect(courseTabOf(FEED.replace("?app_id=appezrn4igg1968", ""))).toBeNull();
});

test("a 圈子 tab hands over its shop's video lessons with their MP3, and nothing else", () => {
  expect(courseLesson(CIRCLE, LESSON)).toBe(true);
  expect(courseRequest(CIRCLE, media(LESSON))).toMatchObject({ kind: "media", pageUrl: LESSON });
  const otherShop = LESSON.replace("appezrn4igg1968", "apphxnsyo2v3845");
  expect(courseLesson(CIRCLE, otherShop)).toBe(false);
  expect(courseRequest(CIRCLE, media(otherShop))).toBeNull();
  expect(courseRequest(CIRCLE, media(LESSON, "https://evil.example/v.mp3"))).toBeNull();
  expect(courseRequest(CIRCLE, { kind: "link", pageUrl: LESSON })).toBeNull();
  // A live lesson's replay is out of a 圈子's reach.
  expect(courseLesson(CIRCLE, LIVE)).toBe(false);
  expect(courseRequest(CIRCLE, media(LIVE, BYTE, LINES))).toBeNull();
});

test("a 圈子 lesson keeps a 课程 of the tab's shop as its course, at the 圈子's address", () => {
  const sent = courseRequest(CIRCLE, { ...media(LESSON), series: series(CIRCLE_COURSE) });
  expect(sent && "series" in sent ? sent.series : null).toEqual({
    key: CIRCLE_COURSE,
    title: "AI 大模型实战",
    index: 3,
    total: 12,
    url: FEED,
  });
  for (const key of [
    CIRCLE_COURSE.replace("appezrn4igg1968", "apphxnsyo2v3845"),
    "xiaoe:appezrn4igg1968:p_68a2b1c3e4b0694c34da0001",
    "xuecheng:appezrn4igg1968:course_2eDYt6IXLyFf4DKDBkfa8dVdH7r",
  ]) {
    const other = courseRequest(CIRCLE, { ...media(LESSON), series: series(key) });
    expect(other).toMatchObject({ kind: "media", pageUrl: LESSON });
    expect(other && "series" in other).toBe(false);
  }
});
