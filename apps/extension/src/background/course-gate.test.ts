import { expect, test } from "bun:test";
import { type CourseTab, courseLesson, courseRequest } from "./course-gate";

const SHOP: CourseTab = { site: "xiaoe", appId: "appezrn4igg1968" };
const LESSON =
  "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6c02e4b0694c34dae2f9";
const MP3 = "https://encrypt-k-vod.xet.tech/9764/b939/v.f1010.mp3?sign=s&t=6adf7bae";
const XC_MP4 = `https://img.ixuecheng.cn/upload/videos/2026/09/${"0".repeat(32)}.mp4`;

const media = (pageUrl: string, mediaUrl = MP3) => ({
  kind: "media",
  pageUrl,
  title: "什么是MCP",
  mediaUrl,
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

test("a 学丞 course tab hands over its lesson MP4 as a link, and nothing of 小鹅通's", () => {
  const tab: CourseTab = { site: "xuecheng" };
  expect(courseRequest(tab, { kind: "link", pageUrl: XC_MP4 })).toMatchObject({ kind: "link" });
  expect(courseRequest(tab, media(XC_MP4))).toBeNull();
  expect(courseLesson(tab, LESSON)).toBe(false);
});
