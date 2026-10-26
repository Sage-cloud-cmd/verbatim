import { expect, test } from "bun:test";
import { bilibiliPartsPage } from "./parts-gate";

const TAB = "https://www.bilibili.com/video/BV1GJ411x7h7/?p=3&spm_id_from=a";

test("a Bilibili video tab asks about the parts of the video it shows, whichever part it names", () => {
  expect(bilibiliPartsPage(TAB, "https://www.bilibili.com/video/BV1GJ411x7h7")?.pageUrl).toBe(
    "https://www.bilibili.com/video/BV1GJ411x7h7?p=3",
  );
  expect(
    bilibiliPartsPage(
      "https://www.bilibili.com/video/av170001?p=2",
      "https://www.bilibili.com/video/av170001",
    )?.aid,
  ).toBe(170001);
});

test("it cannot ask about another video, nor from a page that is not a Bilibili video", () => {
  expect(bilibiliPartsPage(TAB, "https://www.bilibili.com/video/BV1xx411c7mD")).toBeNull();
  expect(bilibiliPartsPage(TAB, "https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
  expect(bilibiliPartsPage(TAB, 42)).toBeNull();
  // A bangumi episode has no parts to list; an av number is not the BV video on the tab.
  expect(
    bilibiliPartsPage(
      "https://www.bilibili.com/bangumi/play/ep733316",
      "https://www.bilibili.com/bangumi/play/ep733316",
    ),
  ).toBeNull();
  expect(bilibiliPartsPage(TAB, "https://www.bilibili.com/video/av170001")).toBeNull();
  expect(
    bilibiliPartsPage(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.bilibili.com/video/BV1GJ411x7h7",
    ),
  ).toBeNull();
  expect(bilibiliPartsPage(undefined, "https://www.bilibili.com/video/BV1GJ411x7h7")).toBeNull();
});
