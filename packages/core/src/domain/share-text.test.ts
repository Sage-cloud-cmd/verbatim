import { expect, test } from "bun:test";
import { extractUrl } from "./share-text";

test("finds the link inside app share text", () => {
  expect(extractUrl("【线性代数的本质】 https://b23.tv/AbC123x 复制此链接，打开哔哩哔哩")).toBe(
    "https://b23.tv/AbC123x",
  );
  expect(extractUrl("7.94 复制打开抖音，看看【作品】https://v.douyin.com/iRNBho6u/，好看")).toBe(
    "https://v.douyin.com/iRNBho6u/",
  );
  expect(extractUrl("看这个 https://example.com/talk.mp3.")).toBe("https://example.com/talk.mp3");
});

test("text without a link yields null", () => {
  expect(extractUrl("线性代数 特征值")).toBeNull();
});

test("a link ends where Chinese text runs on from it without a space", () => {
  expect(extractUrl("https://b23.tv/AbC123x复制此链接，打开哔哩哔哩")).toBe(
    "https://b23.tv/AbC123x",
  );
  expect(extractUrl("看这个https://www.bilibili.com/video/BV1xx411c7mD?p=2很不错")).toBe(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
  );
});

test("the hosts people copy without https:// are links too", () => {
  expect(extractUrl("www.bilibili.com/video/BV1xx411c7mD?p=2")).toBe(
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
  );
  expect(extractUrl("bilibili.com/video/BV1xx411c7mD")).toBe(
    "https://bilibili.com/video/BV1xx411c7mD",
  );
  expect(extractUrl("【线性代数】 b23.tv/AbC123x 复制此链接")).toBe("https://b23.tv/AbC123x");
  expect(extractUrl("7.94 复制打开抖音 v.douyin.com/iRNBho6u/，好看")).toBe(
    "https://v.douyin.com/iRNBho6u/",
  );
  // Only those hosts, and only as a host of their own.
  expect(extractUrl("xbilibili.com/video/1")).toBeNull();
  expect(extractUrl("example.com/talk.mp3")).toBeNull();
  // The scheme, when it is there, is the link's beginning.
  expect(extractUrl("https://www.bilibili.com/video/BV1xx411c7mD")).toBe(
    "https://www.bilibili.com/video/BV1xx411c7mD",
  );
});

test("a bare Bilibili video number is the video", () => {
  expect(extractUrl("BV1xx411c7mD")).toBe("https://www.bilibili.com/video/BV1xx411c7mD");
  expect(extractUrl("看这个BV1xx411c7mD很不错")).toBe(
    "https://www.bilibili.com/video/BV1xx411c7mD",
  );
  expect(extractUrl("bv1xx411c7mD")).toBe("https://www.bilibili.com/video/BV1xx411c7mD");
  // Not part of a longer word, and not one of the wrong length.
  expect(extractUrl("BV1xx411c7mDxyz")).toBeNull();
  expect(extractUrl("XBV1xx411c7mD")).toBeNull();
  expect(extractUrl("BV1xx411c7m")).toBeNull();
});
