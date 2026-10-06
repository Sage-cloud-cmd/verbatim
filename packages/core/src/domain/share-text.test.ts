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
