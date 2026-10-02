import { expect, test } from "bun:test";
import { formatTimestamp, groupParagraphs, paragraphAt, timestampLink } from "./timeline";

test("timestamps switch to h:mm:ss at one hour", () => {
  expect(formatTimestamp(185_900)).toBe("03:05");
  expect(formatTimestamp(3_723_000)).toBe("1:02:03");
});

test("bilibili and youtube links jump to the second, keeping other query params", () => {
  expect(timestampLink("bilibili", "https://www.bilibili.com/video/BV1xx?p=2", 61_500)).toBe(
    "https://www.bilibili.com/video/BV1xx?p=2&t=61",
  );
  expect(timestampLink("youtube", "https://www.youtube.com/watch?v=abc&t=5s", 90_000)).toBe(
    "https://www.youtube.com/watch?v=abc&t=90s",
  );
  expect(timestampLink("douyin", "https://www.douyin.com/video/1", 90_000)).toBe(
    "https://www.douyin.com/video/1",
  );
  expect(timestampLink("upload", null, 90_000)).toBeNull();
});

const seg = (index: number, startMs: number, endMs: number, text: string) => ({
  index,
  startMs,
  endMs,
  text,
});

test("a long pause starts a new paragraph; lines join with a space unless Chinese punctuation ends them", () => {
  const paragraphs = groupParagraphs([
    seg(0, 0, 2_000, "你好"),
    seg(1, 2_000, 4_000, "世界。"),
    seg(2, 4_000, 6_000, "再见"),
    seg(3, 20_000, 22_000, "hello"),
    seg(4, 22_000, 24_000, "world"),
  ]);
  expect(paragraphs.map((p) => [p.firstIndex, p.text])).toEqual([
    [0, "你好 世界。再见"],
    [3, "hello world"],
  ]);
});

test("no paragraph grows past maxMs even without pauses", () => {
  const segments = Array.from({ length: 40 }, (_, i) => seg(i, i * 5_000, (i + 1) * 5_000, "字"));
  const paragraphs = groupParagraphs(segments, { targetMs: 1e9, targetChars: 1e9 });
  expect(paragraphs.length).toBeGreaterThan(1);
  for (const p of paragraphs) expect(p.endMs - p.startMs).toBeLessThanOrEqual(95_000);
});

test("someone else speaking starts a new paragraph, which says who speaks", () => {
  const paragraphs = groupParagraphs([
    { ...seg(0, 0, 2_000, "你小时候成绩好吗？"), speaker: 0 },
    { ...seg(1, 2_000, 4_000, "有过波动，"), speaker: 1 },
    { ...seg(2, 4_000, 6_000, "三年级下滑了。"), speaker: 1 },
    { ...seg(3, 6_000, 8_000, "后来呢？"), speaker: 0 },
  ]);
  expect(paragraphs.map((p) => [p.firstIndex, p.speaker, p.text])).toEqual([
    [0, 0, "你小时候成绩好吗？"],
    [1, 1, "有过波动，三年级下滑了。"],
    [3, 0, "后来呢？"],
  ]);
  // Without speakers, nothing changes and no paragraph claims one.
  const plain = groupParagraphs([seg(0, 0, 2_000, "你好"), seg(1, 2_000, 4_000, "世界")]);
  expect(plain).toEqual([{ firstIndex: 0, startMs: 0, endMs: 4_000, text: "你好 世界" }]);
});

test("the paragraph playing is the last one started; none before the first", () => {
  const paragraphs = [{ startMs: 1_000 }, { startMs: 5_000 }, { startMs: 9_000 }];
  expect([0, 1_000, 4_999, 5_000, 8_000, 60_000].map((ms) => paragraphAt(paragraphs, ms))).toEqual([
    -1, 0, 0, 1, 1, 2,
  ]);
  expect(paragraphAt([], 3_000)).toBe(-1);
});
