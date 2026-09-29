import { describe, expect, test } from "bun:test";
import { createRecognizer } from "./recognize";

const never = (() => {
  throw new Error("no network expected");
}) as unknown as typeof fetch;

/** A fetch that answers each URL with a redirect to the mapped location (or 404). */
function redirects(map: Record<string, string>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const location = map[url];
    return location === undefined
      ? new Response("not found", { status: 404 })
      : new Response(null, { status: 302, headers: { location } });
  }) as typeof fetch;
}

const recognize = (input: string, fetch: typeof globalThis.fetch = never) =>
  createRecognizer({ fetch, userAgent: "test" })(input, new AbortController().signal);

describe("recognize", () => {
  const accepted: [string, string, string][] = [
    // [input, sourceKey, canonicalUrl]
    [
      "https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333.1&t=30",
      "bilibili:bv1gj411x7h7:p1",
      "https://www.bilibili.com/video/BV1GJ411x7h7",
    ],
    [
      "http://m.bilibili.com/video/bv1GJ411x7h7?p=3",
      "bilibili:bv1gj411x7h7:p3",
      "https://www.bilibili.com/video/BV1GJ411x7h7?p=3",
    ],
    [
      "https://bilibili.com/video/av170001?p=1",
      "bilibili:av170001:p1",
      "https://www.bilibili.com/video/av170001",
    ],
    [
      "【标题】 https://www.bilibili.com/video/BV1GJ411x7h7?p=2。快来看！",
      "bilibili:bv1gj411x7h7:p2",
      "https://www.bilibili.com/video/BV1GJ411x7h7?p=2",
    ],
    [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x",
      "youtube:dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://youtu.be/dQw4w9WgXcQ?si=abc",
      "youtube:dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "(see https://youtu.be/dQw4w9WgXcQ).",
      "youtube:dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "链接：https://youtu.be/dQw4w9WgXcQ…",
      "youtube:dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://m.youtube.com/shorts/dQw4w9WgXcQ",
      "youtube:dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://youtube.com/live/dQw4w9WgXcQ/",
      "youtube:dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
      "youtube:dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "7.94 复制打开抖音，看看【某人的作品】 https://www.douyin.com/video/7412345678901234567?previous_page=app 。",
      "douyin:7412345678901234567",
      "https://www.douyin.com/video/7412345678901234567",
    ],
    [
      "https://appabc123.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f?product_id=p_1&type=2",
      "xiaoe:appabc123.h5.xet.pomoho.com:v_66a1b2c3d4e5f",
      "https://appabc123.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f?product_id=p_1&type=2",
    ],
    [
      "看这个 https://cdn.example.org/talks/Intro%20Talk.MP3?sig=1#t=5 吧",
      "web:",
      "https://cdn.example.org/talks/Intro%20Talk.MP3?sig=1",
    ],
  ];

  test.each(accepted)("%s", async (input, sourceKey, canonicalUrl) => {
    const source = await recognize(input);
    expect(source?.canonicalUrl).toBe(canonicalUrl);
    if (sourceKey === "web:") expect(source?.sourceKey).toMatch(/^web:[0-9a-f]{16}$/);
    else expect(source?.sourceKey).toBe(sourceKey);
  });

  test("the same public media URL always gets the same key, different URLs different keys", async () => {
    const a = await recognize("https://cdn.example.org/a.mp4");
    const b = await recognize("https://cdn.example.org/a.mp4#x");
    const c = await recognize("https://cdn.example.org/b.mp4");
    expect(a?.sourceKey).toBe(b?.sourceKey as string);
    expect(a?.sourceKey).not.toBe(c?.sourceKey as string);
  });

  const rejected = [
    "",
    "看看这个视频",
    "ftp://www.bilibili.com/video/BV1GJ411x7h7",
    "https://user:pass@www.bilibili.com/video/BV1GJ411x7h7",
    "https://www.bilibili.com:8443/video/BV1GJ411x7h7",
    "http://www.bilibili.com:443/video/BV1GJ411x7h7",
    "https://www.bilibili.com/bangumi/play/ep123",
    "https://evilbilibili.com/video/BV1GJ411x7h7",
    "https://www.youtube.com/@channel",
    "https://www.youtube.com/watch?v=bad!",
    "https://www.douyin.com/user/MS4wLjAB?modal_id=7412345678901234567",
    "https://www.douyin.com/video/1234",
    "http://appabc.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f",
    "https://a.b.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f",
    "https://appabc.h5.xet.pomoho.com/p/course/text/v_66a1b2c3d4e5f",
    "https://example.org/page.html",
    "https://example.org/video",
    "https://upos-sz-mirror.bilivideo.com/audio.m4a",
    "https://v3-web.douyinvod.com/x/audio.mp4",
    "http://127.0.0.1/a.mp3",
    "http://2130706433/a.mp3",
    "http://localhost/a.mp3",
    "http://[::1]/a.mp3",
    "http://10.0.0.8/a.mp4",
    "https://example.org:8080/a.mp3",
  ];

  test.each(rejected)("rejects %p", async (input) => {
    expect(await recognize(input)).toBeNull();
  });

  test("share text: the first recognisable URL wins", async () => {
    const source = await recognize(
      "推荐 https://example.org/about 以及 https://youtu.be/dQw4w9WgXcQ，还有 https://www.bilibili.com/video/BV1GJ411x7h7",
    );
    expect(source?.sourceKey).toBe("youtube:dQw4w9WgXcQ");
  });

  test("b23.tv short links are followed hop by hop to the canonical video", async () => {
    const fetch = redirects({
      "https://b23.tv/abc123": "https://www.b23.tv/abc123?x=1",
      "https://www.b23.tv/abc123?x=1":
        "https://www.bilibili.com/video/BV1GJ411x7h7?p=2&share_source=copy",
    });
    const source = await recognize("【分享】 https://b23.tv/abc123 ", fetch);
    expect(source).toEqual({
      platform: "bilibili",
      canonicalUrl: "https://www.bilibili.com/video/BV1GJ411x7h7?p=2",
      sourceKey: "bilibili:bv1gj411x7h7:p2",
    });
  });

  test.each([
    ["a non-bilibili destination", "https://example.org/video/BV1GJ411x7h7"],
    ["another platform", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ])("a short link to %s is not a source", async (_, location) => {
    expect(
      await recognize("https://b23.tv/abc123", redirects({ "https://b23.tv/abc123": location })),
    ).toBeNull();
  });

  test("v.douyin.com short links resolve through iesdouyin share pages", async () => {
    const fetch = redirects({
      "https://v.douyin.com/iAbCdEf/":
        "https://www.iesdouyin.com/share/video/7412345678901234567/?region=CN",
    });
    const source = await recognize("复制打开抖音 https://v.douyin.com/iAbCdEf/ 看看", fetch);
    expect(source?.sourceKey).toBe("douyin:7412345678901234567");
  });
});
