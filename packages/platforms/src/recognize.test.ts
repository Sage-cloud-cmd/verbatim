import { describe, expect, test } from "bun:test";
import { xiaoeLessonUrl, xiaoeLiveUrl } from "@verbatim/core";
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

const XC_HEX = "0123456789abcdef0123456789abcdef";
const XC_VIDEO = `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}.mp4`;

const DOUYIN_KEY = "douyin:7412345678901234567";
const DOUYIN_PAGE = "https://www.douyin.com/video/7412345678901234567";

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
    // Bangumi pages: an episode, or a whole work (which fetching resolves or refuses).
    [
      "https://www.bilibili.com/bangumi/play/ep4292440?trackid=web_pegasus_0.router&spm_id_from=333.1007&t=30",
      "bilibili:ep4292440",
      "https://www.bilibili.com/bangumi/play/ep4292440",
    ],
    [
      "http://m.bilibili.com/bangumi/play/SS12548/",
      "bilibili:ss12548",
      "https://www.bilibili.com/bangumi/play/ss12548",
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
      DOUYIN_KEY,
      DOUYIN_PAGE,
    ],
    // The same work, however the link names it: one key, so it is never in a library twice.
    ["https://m.douyin.com/video/7412345678901234567/", DOUYIN_KEY, DOUYIN_PAGE],
    ["https://www.douyin.com/note/7412345678901234567", DOUYIN_KEY, DOUYIN_PAGE],
    ["https://www.douyin.com/user/MS4wLjAB?modal_id=7412345678901234567", DOUYIN_KEY, DOUYIN_PAGE],
    ["https://www.douyin.com/jingxuan?modal_id=7412345678901234567", DOUYIN_KEY, DOUYIN_PAGE],
    [
      "https://www.douyin.com/discover?enter=guide&modal_id=7412345678901234567#top",
      DOUYIN_KEY,
      DOUYIN_PAGE,
    ],
    // On the work's own page, the page wins over an overlay, as in the extension.
    [
      "https://www.douyin.com/video/7412345678901234567?modal_id=7499999999999999999",
      DOUYIN_KEY,
      DOUYIN_PAGE,
    ],
    [
      "https://www.iesdouyin.com/share/video/7412345678901234567/?region=CN&from=web_code_link",
      DOUYIN_KEY,
      DOUYIN_PAGE,
    ],
    ["https://www.iesdouyin.com/share/note/7412345678901234567/", DOUYIN_KEY, DOUYIN_PAGE],
    ["https://iesdouyin.com/share/slides/7412345678901234567", DOUYIN_KEY, DOUYIN_PAGE],
    [
      "https://appabc123.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f?product_id=p_1&type=2",
      "xiaoe:appabc123.h5.xet.pomoho.com:v_66a1b2c3d4e5f",
      "https://appabc123.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f?product_id=p_1&type=2",
    ],
    // 学丞: the lesson MP4 the course page hands its buyer; query and hash dropped, hex lowercased.
    [
      `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}.mp4`,
      `xuecheng:${XC_HEX}`,
      `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}.mp4`,
    ],
    [
      `https://IMG.ixuecheng.cn/upload/videos/2026/09/${XC_HEX.toUpperCase()}_t.mp4?x=1#t=5`,
      `xuecheng:${XC_HEX}_t`,
      `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}_t.mp4`,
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
    "https://www.bilibili.com/bangumi/play/ep0123",
    "https://www.bilibili.com/bangumi/play/ep123x",
    "https://www.bilibili.com/x/bangumi/play/ep123",
    "https://evilbilibili.com/video/BV1GJ411x7h7",
    "https://www.youtube.com/@channel",
    "https://www.youtube.com/watch?v=bad!",
    "https://www.douyin.com/video/1234",
    "https://www.douyin.com/note/1234",
    "https://www.douyin.com/user/MS4wLjAB?modal_id=1234567",
    "https://www.douyin.com/user/MS4wLjAB?modal_id=741234567890123456789012345678901",
    "https://www.douyin.com/user/MS4wLjAB?modal_id=7412345678901234567x",
    "https://www.douyin.com/user/7412345678901234567",
    "https://www.douyin.com:8443/jingxuan?modal_id=7412345678901234567",
    "https://user@www.douyin.com/note/7412345678901234567",
    "https://www.iesdouyin.com/share/user/7412345678901234567",
    "https://www.iesdouyin.com/share/video/1234/",
    "https://www.iesdouyin.com/share/video/7412345678901234567/extra",
    "https://www.iesdouyin.com:8443/share/video/7412345678901234567/",
    "https://m.iesdouyin.com.evil.example/share/video/7412345678901234567/",
    "http://appabc.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f",
    "https://a.b.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f",
    "https://appabc.h5.xet.pomoho.com/p/course/text/v_66a1b2c3d4e5f",
    // 学丞: only the plain lesson MP4 is a source; everything else on the site is not media at all.
    XC_VIDEO.replace("https:", "http:"),
    XC_VIDEO.replace("img.", "cdn."),
    XC_VIDEO.replace("img.", ""),
    XC_VIDEO.replace("img.ixuecheng.cn", "img.ixuecheng.cn:8443"),
    `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}.key`,
    `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}.ts`,
    `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX.slice(1)}.mp4`,
    `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}0.mp4`,
    `https://img.ixuecheng.cn/upload/videos/2026/09/${"g".repeat(32)}.mp4`,
    `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}_.mp4`,
    `https://img.ixuecheng.cn/upload/videos/2026/09/${XC_HEX}_toolongsuffix.mp4`,
    `https://img.ixuecheng.cn/upload/videos/26/9/${XC_HEX}.mp4`,
    `https://img.ixuecheng.cn/upload/videos/2026/09/x/${XC_HEX}.mp4`,
    `https://img.ixuecheng.cn/upload/other/2026/09/${XC_HEX}.mp4`,
    "https://www.ixuecheng.cn/upload/videos/intro.mp4",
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

  test("a b23.tv link to a bangumi episode is that episode", async () => {
    const fetch = redirects({
      "https://b23.tv/ep321808": "https://www.bilibili.com/bangumi/play/ep321808?share=1",
    });
    expect((await recognize("https://b23.tv/ep321808", fetch))?.sourceKey).toBe(
      "bilibili:ep321808",
    );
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

  test("a short link to an image post is the same kind of source; one to a profile is none", async () => {
    const share = "https://www.iesdouyin.com/share";
    const fetch = redirects({
      "https://v.douyin.com/note01/": `${share}/note/7412345678901234567/?region=CN`,
      "https://v.douyin.com/slide1/": `${share}/slides/7412345678901234567/`,
      "https://v.douyin.com/person/": `${share}/user/7412345678901234567?sec_uid=1`,
    });
    for (const code of ["note01", "slide1"]) {
      expect(await recognize(`https://v.douyin.com/${code}/`, fetch)).toEqual({
        platform: "douyin",
        canonicalUrl: DOUYIN_PAGE,
        sourceKey: DOUYIN_KEY,
      });
    }
    expect(await recognize("https://v.douyin.com/person/", fetch)).toBeNull();
  });
});

describe("小鹅通 lesson address from the extension", () => {
  // The extension names a lesson by `xiaoeLessonUrl` whatever domain it was watched on; the
  // server must take it as the same video it has always stored for that lesson's 手机版 page.
  test("is the 手机版 page the server already knows", async () => {
    const url = xiaoeLessonUrl("appezrn4igg1968", "v_698d9570e4b0694c5b88d452");
    expect(url).not.toBeNull();
    const source = await recognize(url ?? "", never);
    expect(source).toMatchObject({
      platform: "xiaoe",
      sourceKey: "xiaoe:appezrn4igg1968.h5.xet.pomoho.com:v_698d9570e4b0694c5b88d452",
    });
  });

  // A live lesson, by `xiaoeLiveUrl`: its own video, never the same as a video lesson's, and the
  // same one however the page's address was dressed.
  test("a live lesson is its own video under the same shop", async () => {
    const url = xiaoeLiveUrl("appezrn4igg1968", "l_692d35fee4b0694ca14f0eed");
    expect(url).not.toBeNull();
    const expected = {
      platform: "xiaoe" as const,
      canonicalUrl: url ?? "",
      sourceKey: "xiaoe:appezrn4igg1968.h5.xet.pomoho.com:l_692d35fee4b0694ca14f0eed",
    };
    expect(await recognize(url ?? "", never)).toEqual(expected);
    expect(await recognize(`${url}/?app_id=appezrn4igg1968&type=2#x`, never)).toEqual(expected);
    for (const refused of [
      "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/alive/v_692d35fee4b0694ca14f0eed",
      "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/alive/l_692d35fee4b0694ca14f0eed/x",
      "http://appezrn4igg1968.h5.xet.pomoho.com/p/course/alive/l_692d35fee4b0694ca14f0eed",
    ]) {
      expect(await recognize(refused, never)).toBeNull();
    }
  });

  test.each([
    ["not a shop id", "study", "v_698d9570e4b0694c5b88d452"],
    ["not a video lesson", "appezrn4igg1968", "a_698d9570e4b0694c5b88d452"],
    ["a path in the id", "appezrn4igg1968", "v_698d9570e4b/../x"],
  ])("refuses %s", (_name, appId, videoId) => {
    expect(xiaoeLessonUrl(appId, videoId)).toBeNull();
  });
});
