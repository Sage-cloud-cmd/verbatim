import { expect, test } from "bun:test";
import { recognizePage } from "../capture/pages";
import { bilibiliPartsPage, JUMP_MS, jumpLanded, jumpMark } from "./parts-gate";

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

test("a jump from the 选集 list opens the panel on the next page of the same video, once and soon", () => {
  const from = bilibiliPartsPage(TAB, TAB);
  if (!from) throw new Error("not a parts page");
  const mark = jumpMark(from, 1_000);
  const part = (url: string) => recognizePage(url);
  expect(jumpLanded(mark, part("https://www.bilibili.com/video/BV1GJ411x7h7?p=5"), 1_000)).toBe(
    true,
  );
  // Too late, another video, a page that is not a video, nothing marked.
  expect(
    jumpLanded(mark, part("https://www.bilibili.com/video/BV1GJ411x7h7?p=5"), 1_000 + JUMP_MS + 1),
  ).toBe(false);
  expect(jumpLanded(mark, part("https://www.bilibili.com/video/BV1xx411c7mD"), 1_000)).toBe(false);
  expect(jumpLanded(mark, part("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), 1_000)).toBe(false);
  expect(jumpLanded(undefined, part(TAB), 1_000)).toBe(false);
});
