import { describe, expect, test } from "bun:test";
import { bilibiliBodyToSegments, bilibiliLink, chooseSubtitleTrack } from "./bilibili";
import { douyinSighting, isDouyinAudioUrl, trustedCapture, xiaoeSighting } from "./media";
import { recognizePage, unsupportedPage } from "./pages";
import { MAX_SEGMENTS } from "./segments";
import { captionProblem, cuesFitVideo, json3ToSegments, rankCaptionTracks } from "./youtube";

describe("YouTube json3 → segments", () => {
  test("joins parts, decodes entities, and fills a missing end from the next start", () => {
    const segments = json3ToSegments({
      events: [
        { tStartMs: 0, dDurationMs: 1500, segs: [{ utf8: "Tom &amp; " }, { utf8: "Jerry" }] },
        { tStartMs: 1500, segs: [{ utf8: "\n" }] },
        { tStartMs: 2000, segs: [{ utf8: "it&#39;s  here" }] },
        { tStartMs: 4200, dDurationMs: 800, segs: [{ utf8: "end" }] },
        { tStartMs: 9000, aAppend: 1 },
      ],
    });
    expect(segments).toEqual([
      { startMs: 0, endMs: 1500, text: "Tom & Jerry" },
      { startMs: 2000, endMs: 4200, text: "it's here" },
      { startMs: 4200, endMs: 5000, text: "end" },
    ]);
  });

  test("never sends more segments than an import allows", () => {
    const events = Array.from({ length: MAX_SEGMENTS + 50 }, (_, i) => ({
      tStartMs: i * 1000,
      dDurationMs: 900,
      segs: [{ utf8: `line ${i}` }],
    }));
    expect(json3ToSegments({ events })).toHaveLength(MAX_SEGMENTS);
  });

  test("tracks: human captions first, then the browser's language, then Chinese", () => {
    const tracks = [
      { baseUrl: "a", languageCode: "en", asr: true },
      { baseUrl: "b", languageCode: "ja", asr: false },
      { baseUrl: "c", languageCode: "zh-Hans", asr: false },
      { baseUrl: "d", languageCode: "en", asr: false },
    ];
    expect(rankCaptionTracks(tracks, ["en-US"]).map((t) => t.baseUrl)).toEqual([
      "d",
      "c",
      "b",
      "a",
    ]);
    expect(rankCaptionTracks(tracks, ["fr"]).map((t) => t.baseUrl)).toEqual(["c", "b", "d", "a"]);
  });

  test("no captions, captions YouTube would not hand over, and an unreadable page are told apart", () => {
    const track = { baseUrl: "a", languageCode: "en", asr: true };
    const reasons = [captionProblem([]), captionProblem([track]), captionProblem(null)];
    expect(new Set(reasons).size).toBe(3);
    // Only a video that has none is told it has none.
    expect(reasons.map((reason) => reason.includes("没有字幕"))).toEqual([true, false, false]);
  });

  test("transcript-panel rows that run past the end of the video are another video's", () => {
    const cues = [
      { startMs: 0, text: "a" },
      { startMs: 590_000, text: "b" },
    ];
    expect(cuesFitVideo(cues, 600)).toBe(true);
    // Left over from the hour-long video the page showed before this three-minute one.
    expect(cuesFitVideo(cues, 180)).toBe(false);
    // The length is not always known; no rows is never a transcript.
    expect(cuesFitVideo(cues, 0)).toBe(true);
    expect(cuesFitVideo([], 600)).toBe(false);
  });
});

describe("Bilibili subtitle track", () => {
  const track = (lan: string, extra: Record<string, unknown> = {}) => ({
    lan,
    subtitle_url: `//aisubtitle.hdslb.com/bfs/${lan}.json`,
    ...extra,
  });

  test("Chinese human subtitles beat AI subtitles, which beat other languages", () => {
    const choice = (tracks: unknown[]) => chooseSubtitleTrack(tracks)?.lan;
    expect(choice([track("en-US"), track("ai-zh", { ai_type: 0 }), track("zh-CN")])).toBe("zh-CN");
    expect(choice([track("en-US"), track("ai-zh", { ai_type: 0 })])).toBe("ai-zh");
    expect(choice([track("en-US")])).toBe("en-US");
  });

  test("AI translations and tracks off Bilibili's hosts are never chosen", () => {
    expect(chooseSubtitleTrack([track("ai-en", { ai_type: 1 })])).toBeNull();
    expect(chooseSubtitleTrack([track("zh-CN", { ai_type: 1 })])).toBeNull();
    expect(
      chooseSubtitleTrack([{ lan: "zh-CN", subtitle_url: "https://evil.example.com/zh.json" }]),
    ).toBeNull();
  });

  test("body rows become segments in milliseconds", () => {
    expect(
      bilibiliBodyToSegments([
        { from: 1.5, to: 3.25, content: "第一句" },
        { from: 4, to: 5, content: "   " },
      ]),
    ).toEqual([{ startMs: 1500, endMs: 3250, text: "第一句" }]);
  });
});

describe("Bilibili without captions: the link the server fetches", () => {
  const PAGE = "https://www.bilibili.com/video/BV1ab411c7de?p=2";

  test("carries the title and length the page's video record already gave", () => {
    const view = {
      title: "  线性代数  ",
      duration: 3_000,
      pages: [
        { cid: 1, part: "第一讲", duration: 1_200 },
        { cid: 2, part: "第二讲", duration: 1_800 },
      ],
    };
    // Part 2 of a video in parts: its own name and its own length.
    expect(bilibiliLink(PAGE, view, 2)).toEqual({
      kind: "link",
      pageUrl: PAGE,
      title: "线性代数 · 第二讲",
      durationMs: 1_800_000,
    });
    // A single video: the video's own title and length.
    expect(bilibiliLink(PAGE, { title: "一集", duration: 95, pages: [{ cid: 1 }] }, 1)).toEqual({
      kind: "link",
      pageUrl: PAGE,
      title: "一集",
      durationMs: 95_000,
    });
  });

  test("names nothing it did not read: the server titles the video itself then", () => {
    expect(bilibiliLink(PAGE, null, 1)).toEqual({ kind: "link", pageUrl: PAGE });
    expect(bilibiliLink(PAGE, { title: " ", duration: -5, pages: [] }, 1)).toEqual({
      kind: "link",
      pageUrl: PAGE,
    });
  });
});

describe("Douyin audio address", () => {
  const audio = "https://v26-web.douyinvod.com/abc/media-audio-und-mp4a/?a=6383";
  const detail = (audioMeta: unknown, awemeId = "7400000000000000001") => ({
    aweme_detail: {
      aweme_id: awemeId,
      desc: "  一条\n视频 ",
      duration: 15_234,
      video: { bit_rate_audio: [{ audio_meta: audioMeta }] },
    },
  });

  test("takes the douyinvod audio track, in either url_list shape", () => {
    for (const meta of [
      { url_list: ["https://evil.example.com/audio.mp4", audio] },
      { url_list: { main_url: audio, backup_url: "https://x.douyinvod.com/video/1" } },
    ]) {
      expect(douyinSighting(detail(meta))?.capture).toEqual({
        videoId: "7400000000000000001",
        title: "一条 视频",
        durationMs: 15_234,
        mediaUrl: audio,
      });
    }
  });

  test("refuses non-audio paths, other hosts and plain http", () => {
    expect(isDouyinAudioUrl("https://v26-web.douyinvod.com/abc/video-only/")).toBe(false);
    expect(isDouyinAudioUrl("https://douyinvod.com.evil.example/audio")).toBe(false);
    expect(isDouyinAudioUrl("http://v26-web.douyinvod.com/audio")).toBe(false);
    // The details were seen and name no usable audio: said as such, not passed over in silence.
    expect(douyinSighting(detail({ url_list: ["https://cdn.example.com/audio.m4a"] }))).toEqual({
      videoId: "7400000000000000001",
      capture: null,
    });
    // Not the details of a video at all.
    expect(douyinSighting({ status_code: 0 })).toBeNull();
    expect(douyinSighting(detail({ url_list: [audio] }, "abc"))).toBeNull();
  });

  test("a capture for another video than the page shows is dropped", () => {
    const posted = { videoId: "7400000000000000001", title: "x", mediaUrl: audio };
    expect(trustedCapture(posted, "7400000000000000999", isDouyinAudioUrl)).toBeNull();
    expect(
      trustedCapture(
        { ...posted, mediaUrl: "https://evil.example.com/audio" },
        posted.videoId,
        isDouyinAudioUrl,
      ),
    ).toBeNull();
  });
});

describe("Xiaoe audio address", () => {
  const payload = (url: string, id = "v_64f0a1b2c3d4e5") => ({
    data: {
      video_info: { resource_id: id, title: "第一课", video_length: 1800, video_audio_url: url },
    },
  });
  const mp3 = "https://encrypt-k-vod.xet.tech/9764/audio/lesson.mp3?sign=abc&t=6700";

  test("takes the lesson mp3 on encrypt-k-vod.xet.tech", () => {
    expect(xiaoeSighting(payload(mp3))?.capture).toEqual({
      videoId: "v_64f0a1b2c3d4e5",
      title: "第一课",
      durationMs: 1_800_000,
      mediaUrl: mp3,
    });
  });

  test("other hosts and HLS playlists are not audio: the lesson is seen, without an address", () => {
    const seenWithoutAudio = { videoId: "v_64f0a1b2c3d4e5", capture: null };
    expect(xiaoeSighting(payload("https://other.xet.tech/9764/lesson.mp3"))).toEqual(
      seenWithoutAudio,
    );
    expect(xiaoeSighting(payload("https://encrypt-k-vod.xet.tech/drm/lesson.m3u8"))).toEqual(
      seenWithoutAudio,
    );
    // A capture for another lesson than the page shows is dropped where it is used.
    const other = xiaoeSighting(payload(mp3, "v_other000000"))?.capture;
    expect(trustedCapture(other, "v_64f0a1b2c3d4e5", () => true)).toBeNull();
    expect(xiaoeSighting({ data: { goods_info: {} } })).toBeNull();
  });
});

describe("page addresses", () => {
  test("each supported page maps to the canonical address the server dedupes on", () => {
    const pageUrl = (url: string) => recognizePage(url)?.pageUrl ?? null;
    expect(pageUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&list=x")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
    expect(pageUrl("https://m.bilibili.com/video/BV1GJ411x7h7/?p=3&spm_id_from=a")).toBe(
      "https://www.bilibili.com/video/BV1GJ411x7h7?p=3",
    );
    expect(pageUrl("https://www.bilibili.com/video/BV1GJ411x7h7?p=1")).toBe(
      "https://www.bilibili.com/video/BV1GJ411x7h7",
    );
    expect(pageUrl("https://www.douyin.com/jingxuan?modal_id=7400000000000000001")).toBe(
      "https://www.douyin.com/video/7400000000000000001",
    );
    expect(
      pageUrl("https://shop1.h5.xet.pomoho.com/p/course/video/v_64f0a1b2c3d4e5?pro_id=p_1"),
    ).toBe("https://shop1.h5.xet.pomoho.com/p/course/video/v_64f0a1b2c3d4e5");
    expect(pageUrl("https://www.youtube.com/feed/subscriptions")).toBeNull();
    expect(pageUrl("http://www.bilibili.com/video/BV1GJ411x7h7")).toBeNull();
  });

  test("other pages that play one video the server can take are recognised as that video", () => {
    const page = (url: string) => recognizePage(url);
    // A short and a live stream are their watch page's video.
    for (const path of [
      "shorts/dQw4w9WgXcQ",
      "live/dQw4w9WgXcQ?feature=share",
      "shorts/dQw4w9WgXcQ/",
    ]) {
      expect(page(`https://www.youtube.com/${path}`)).toEqual({
        platform: "youtube",
        videoId: "dQw4w9WgXcQ",
        pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      });
    }
    // Bilibili's playlist players name the video in the query; it is the same video as its own page.
    for (const url of [
      "https://www.bilibili.com/list/watchlater?bvid=BV1GJ411x7h7&oid=80433022",
      "https://www.bilibili.com/list/ml1234567?oid=80433022&bvid=BV1GJ411x7h7",
      "https://www.bilibili.com/festival/2026bnj?bvid=BV1GJ411x7h7",
    ]) {
      expect(page(url)).toEqual(page("https://www.bilibili.com/video/BV1GJ411x7h7"));
    }
    expect(page("https://www.bilibili.com/list/watchlater?bvid=BV1GJ411x7h7&p=3")?.pageUrl).toBe(
      "https://www.bilibili.com/video/BV1GJ411x7h7?p=3",
    );
    // A bangumi episode has no BV id to read subtitles by: it goes to the server as its own link.
    expect(page("https://www.bilibili.com/bangumi/play/ep733316?from_spmid=666")).toEqual({
      platform: "bilibili",
      bvid: null,
      aid: null,
      p: 1,
      pageUrl: "https://www.bilibili.com/bangumi/play/ep733316",
    });
    expect(page("https://www.bilibili.com/bangumi/play/SS41410/")?.pageUrl).toBe(
      "https://www.bilibili.com/bangumi/play/ss41410",
    );
    // A `bvid` in the query of any other page names nothing.
    expect(page("https://www.bilibili.com/read/cv1?bvid=BV1GJ411x7h7")).toBeNull();
    expect(page("https://www.bilibili.com/list/watchlater")).toBeNull();
  });

  test("a page that plays a video Verbatim cannot take is told apart from one that plays none", () => {
    // The person is watching something: "open a video page" would be the wrong thing to say.
    for (const [url, site] of [
      ["https://www.bilibili.com/cheese/play/ep12345", "bilibili"],
      ["https://www.bilibili.com/list/watchlater", "bilibili"],
      ["https://www.youtube.com/embed/dQw4w9WgXcQ", "youtube"],
      ["https://www.douyin.com/note/7400000000000000001", "douyin"],
      ["https://www.douyin.com/?recommend=1", "douyin"],
      ["https://shop1.h5.xet.pomoho.com/p/course/audio/a_64f0a1b2c3d4e5", "xiaoe"],
      ["https://shop1.h5.xet.pomoho.com/v1/course/video/v_64f0a1b2c3d4e5", "xiaoe"],
    ] as const) {
      expect(recognizePage(url)).toBeNull();
      expect(unsupportedPage(url)).toBe(site);
    }
    // Nothing is playing on these, and a page that is supported is not "unsupported".
    for (const url of [
      "https://www.bilibili.com/",
      "https://www.youtube.com/feed/subscriptions",
      "https://www.douyin.com/user/MS4wLjABAAAA",
      "https://shop1.h5.xet.pomoho.com/p/decorate/homepage",
      "https://example.com/video/1",
      "https://www.bilibili.com/video/BV1GJ411x7h7",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    ]) {
      expect(unsupportedPage(url)).toBeNull();
    }
  });
});
