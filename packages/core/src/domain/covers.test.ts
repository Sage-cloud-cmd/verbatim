import { expect, test } from "bun:test";
import { CoverPath } from "@verbatim/contract";
import { coverPath, youtubeThumbnail } from "./covers";

test("a saved cover is served same-origin, its URL changing with it; none before", () => {
  const path = coverPath("abc", new Date(1_790_000_000_000));
  expect(path).toBe("/api/videos/abc/cover?v=1790000000000");
  expect(CoverPath.safeParse(path).success).toBe(true);
  expect(coverPath("abc", null)).toBeNull();
});

test("YouTube's thumbnail comes from the video id in the link; nothing else has one", () => {
  const thumb = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
  expect(youtubeThumbnail("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5s")).toBe(thumb);
  expect(youtubeThumbnail("https://youtu.be/dQw4w9WgXcQ")).toBe(thumb);
  for (const url of [
    "https://www.youtube.com/watch?v=../../x",
    "https://evil.example.com/watch?v=dQw4w9WgXcQ",
    "https://www.bilibili.com/video/BV1xx",
    null,
  ]) {
    expect(youtubeThumbnail(url)).toBeNull();
  }
});
