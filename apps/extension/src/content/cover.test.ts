import { expect, test } from "bun:test";
import { httpsAddress, pageCover } from "./cover";

/** Just enough of a page: its share image and its video's poster. */
function page(og: string | null, poster: string | null): Document {
  return {
    baseURI: "https://www.douyin.com/video/7300000000000000001",
    querySelector: (selector: string) =>
      selector === 'meta[property="og:image"]' && og !== null
        ? { content: og }
        : selector === "video" && poster !== null
          ? { poster }
          : null,
  } as unknown as Document;
}

test("the page's share image, else the video's poster, as https", () => {
  expect(pageCover(page("http://p3.douyinpic.com/a.jpeg?sig=1", "https://x.example/p.jpg"))).toBe(
    "https://p3.douyinpic.com/a.jpeg?sig=1",
  );
  expect(pageCover(page(null, "//p9.douyinpic.com/poster.webp"))).toBe(
    "https://p9.douyinpic.com/poster.webp",
  );
  expect(pageCover(page("javascript:alert(1)", "data:image/png;base64,AAAA"))).toBeUndefined();
  expect(pageCover(page(null, null))).toBeUndefined();
});

test("only absolute http(s) addresses within the import's length limit", () => {
  const base = "https://www.bilibili.com/video/BV1xx";
  expect(httpsAddress("http://i0.hdslb.com/a.jpg", base)).toBe("https://i0.hdslb.com/a.jpg");
  expect(httpsAddress(42, base)).toBeUndefined();
  expect(httpsAddress(`https://a.example/${"x".repeat(4_000)}`, base)).toBeUndefined();
});
