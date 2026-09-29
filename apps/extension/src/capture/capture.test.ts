import { describe, expect, test } from "bun:test";
import { bilibiliBodyToSegments, chooseSubtitleTrack } from "./bilibili";
import { douyinCapture, isDouyinAudioUrl, trustedCapture, xiaoeCapture } from "./media";
import { recognizePage } from "./pages";
import { MAX_SEGMENTS } from "./segments";
import { json3ToSegments, rankCaptionTracks } from "./youtube";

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
      expect(douyinCapture(detail(meta), "7400000000000000001")).toEqual({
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
    expect(
      douyinCapture(
        detail({ url_list: ["https://cdn.example.com/audio.m4a"] }),
        "7400000000000000001",
      ),
    ).toBeNull();
  });

  test("a capture for another video than the page shows is dropped", () => {
    expect(douyinCapture(detail({ url_list: [audio] }), "7400000000000000999")).toBeNull();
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
    expect(xiaoeCapture(payload(mp3), "v_64f0a1b2c3d4e5")).toEqual({
      videoId: "v_64f0a1b2c3d4e5",
      title: "第一课",
      durationMs: 1_800_000,
      mediaUrl: mp3,
    });
  });

  test("refuses other hosts, HLS playlists and other lessons", () => {
    expect(
      xiaoeCapture(payload("https://other.xet.tech/9764/lesson.mp3"), "v_64f0a1b2c3d4e5"),
    ).toBeNull();
    expect(
      xiaoeCapture(payload("https://encrypt-k-vod.xet.tech/drm/lesson.m3u8"), "v_64f0a1b2c3d4e5"),
    ).toBeNull();
    expect(xiaoeCapture(payload(mp3), "v_other000000")).toBeNull();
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
});
