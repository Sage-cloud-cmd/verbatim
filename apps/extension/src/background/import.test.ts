import { expect, test } from "bun:test";
import type { CreateVideoResponse, ImportRequest, VideoSummary } from "@verbatim/contract";
import { recognizePage, type VideoPage } from "../capture/pages";
import type { Result } from "../lib/api";
import { runImport } from "./import";

const DOUYIN = "https://www.douyin.com/video/7400000000000000001";
const XIAOE = "https://appabc123xyz.h5.xet.pomoho.com/p/course/video/v_64f0a1b2c3d4e5";
const YOUTUBE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const page = (url: string) => recognizePage(url) as VideoPage;

const video = (over: Partial<VideoSummary> = {}): VideoSummary => ({
  id: "v1",
  title: "视频",
  platform: "douyin",
  sourceUrl: DOUYIN,
  durationMs: null,
  createdAt: "2026-10-01T08:00:00.000Z",
  transcriptRevision: null,
  transcript: { state: "queued", position: 1 },
  notes: { state: "waiting" },
  coverUrl: null,
  ...over,
});

const media = (
  pageUrl: string,
  mediaUrl = "https://v26-web.douyinvod.com/abc/media-audio-und-mp4a/?sign=old",
  backupMediaUrls?: string[],
): ImportRequest => ({
  kind: "media",
  pageUrl,
  title: "视频",
  mediaUrl,
  ...(backupMediaUrls ? { backupMediaUrls } : {}),
});
const MP3 = "https://encrypt-k-vod.xet.tech/9764/b9/v.f1010.mp3?sign=s&t=6adf7bae";
const LIVE = "https://appabc123xyz.h5.xet.pomoho.com/p/course/alive/l_692d35fee4b0694ca14f0eed";
const replay = (host: string) => `https://${host}/a/b/playlist_eof.m3u8?sign=s&t=1&us=x`;

const expired: Result<CreateVideoResponse> = {
  ok: false,
  message: "音频地址已失效，请刷新视频页面后再试",
  code: "unsupported_source",
};

/** Runs an import whose page offers `offer` and whose server answers `answers` in turn. */
async function run(
  url: string,
  offer: Result<ImportRequest>,
  answers: Result<CreateVideoResponse>[],
) {
  const log: string[] = [];
  const submitted: ImportRequest[] = [];
  const result = await runImport(page(url), false, {
    capture: async () => {
      log.push("capture");
      return offer;
    },
    submit: async (request) => {
      log.push(`submit:${request.kind}`);
      submitted.push(request);
      return answers.shift() ?? { ok: false, message: "no more answers" };
    },
    refused: () => void log.push("refused"),
    stage: (stage) => void log.push(`stage:${stage}`),
  });
  return { result, log, submitted };
}

test("each step is reported as it starts: reading the page before anything is sent", async () => {
  const { result, log } = await run(DOUYIN, { ok: true, value: media(DOUYIN) }, [
    { ok: true, value: { video: video({ transcript: { state: "fetching" } }), reused: false } },
  ]);
  expect(log).toEqual(["stage:reading", "capture", "stage:sent", "submit:media"]);
  // The server answered before it has the audio: the answer says what was sent, nothing more.
  expect(result.ok && result.value.sent).toBe("media");
  expect(result.ok && result.value.video.transcript.state).toBe("fetching");
});

test("a Douyin address the server calls unusable is dropped, and the link goes in its place", async () => {
  const queued = { ok: true as const, value: { video: video(), reused: false } };
  const { result, log, submitted } = await run(DOUYIN, { ok: true, value: media(DOUYIN) }, [
    expired,
    queued,
  ]);
  // What went over in the end was the link: the panel has nothing left to fall back to.
  expect(result).toEqual({ ok: true, value: { ...queued.value, sent: "link" } });
  expect(log.slice(3)).toEqual(["submit:media", "refused", "submit:link"]);
  expect(submitted[1]).toEqual({ kind: "link", pageUrl: DOUYIN });
});

test("a 小鹅通 address the server calls unusable is dropped too, and the server's reason shown", async () => {
  const { result, log } = await run(XIAOE, { ok: true, value: media(XIAOE, MP3) }, [expired]);
  expect(result).toEqual(expired);
  // Nothing else can be sent for a lesson: no second request.
  expect(log.slice(3)).toEqual(["submit:media", "refused"]);
});

test("a refusal that says nothing about the address leaves it usable for the next try", async () => {
  const busy: Result<CreateVideoResponse> = {
    ok: false,
    message: "同时最多转 3 个视频，请等前面的转完",
    code: "limit_reached",
  };
  const { result, log } = await run(DOUYIN, { ok: true, value: media(DOUYIN) }, [busy]);
  expect(result).toEqual(busy);
  expect(log).not.toContain("refused");
  expect(log.filter((entry) => entry.startsWith("submit"))).toHaveLength(1);
});

test("what the page offers for another address than the tab's is not sent", async () => {
  const { result, submitted } = await run(DOUYIN, { ok: true, value: media(XIAOE) }, []);
  expect(result.ok).toBe(false);
  expect(submitted).toEqual([]);
});

test("a 小鹅通 page goes over only with its own kind of address: MP3 for a video, replay for a live", async () => {
  const created: Result<CreateVideoResponse> = {
    ok: true,
    value: { video: video({ platform: "xiaoe" }), reused: false },
  };
  const lines = [replay("ttv-tos.xet.tech"), replay("htv-tos.xet.tech")];
  const live = await run(
    LIVE,
    { ok: true, value: media(LIVE, replay("v-tos-k.xiaoeknow.com"), lines) },
    [created],
  );
  expect(live.submitted).toHaveLength(1);
  expect(live.submitted[0]).toMatchObject({ backupMediaUrls: lines });
  for (const [url, offer] of [
    [LIVE, media(LIVE, MP3)],
    [XIAOE, media(XIAOE, replay("v-tos-k.xiaoeknow.com"))],
    [XIAOE, media(XIAOE, MP3, [MP3])],
    [LIVE, media(LIVE, replay("v-tos-k.xiaoeknow.com"), ["https://evil.example/x.m3u8"])],
    [XIAOE, { kind: "link", pageUrl: XIAOE }],
  ] as const) {
    const refused = await run(url, { ok: true, value: offer as ImportRequest }, [created]);
    expect(refused.result.ok).toBe(false);
    expect(refused.submitted).toEqual([]);
  }
});

test("captions just sent come back as the transcript the server stored, only when it stored them", async () => {
  const captions: ImportRequest = {
    kind: "subtitles",
    pageUrl: YOUTUBE,
    title: "Lecture",
    language: "en",
    segments: [
      { startMs: 4_000, endMs: 4_000, text: "  second   line " },
      { startMs: 0, endMs: 2_000, text: "first", speaker: 1 },
      { startMs: 2_000, endMs: 3_000, text: "   " },
    ],
  };
  const ready = video({
    platform: "youtube",
    transcript: { state: "ready" },
    transcriptRevision: 1,
  });
  const stored = await run(YOUTUBE, { ok: true, value: captions }, [
    { ok: true, value: { video: ready, reused: false } },
  ]);
  // Sorted, blank lines dropped, whitespace collapsed, ends repaired, numbered: as the server does.
  expect(stored.result.ok && stored.result.value.segments).toEqual([
    { index: 0, startMs: 0, endMs: 2_000, text: "first", speaker: 1 },
    { index: 1, startMs: 4_000, endMs: 8_000, text: "second line" },
  ]);
  // Already in the library: the server kept its own transcript, which may be another one.
  const kept = await run(YOUTUBE, { ok: true, value: captions }, [
    { ok: true, value: { video: ready, reused: true } },
  ]);
  expect(kept.result.ok && "segments" in kept.result.value).toBe(false);
  // A server that does not say which revision it stored: read it back rather than guess.
  const { transcriptRevision: _, ...unnumbered } = ready;
  const old = await run(YOUTUBE, { ok: true, value: captions }, [
    { ok: true, value: { video: unnumbered, reused: false } },
  ]);
  expect(old.result.ok && "segments" in old.result.value).toBe(false);
});
