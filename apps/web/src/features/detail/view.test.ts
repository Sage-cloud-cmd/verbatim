import { expect, test } from "bun:test";
import type { VideoDetail, VideoSummary } from "@verbatim/contract";
import { knownTranscriptRevision, transcriptReadable } from "../../api/queries";
import { paneScrollTarget, playerKnown, videoView } from "./view";

const summary: VideoSummary = {
  id: "v1",
  title: "讲座 #学习方法",
  platform: "upload",
  sourceUrl: null,
  durationMs: 60_000,
  createdAt: "2026-09-01T00:00:00.000Z",
  transcriptRevision: 3,
  transcript: { state: "ready" },
  notes: { state: "ready", edited: false, stale: false },
  coverUrl: null,
};

const detail: VideoDetail = {
  ...summary,
  language: "zh",
  transcriptInfo: { origin: "asr", engine: null, segmentCount: 12, revision: 4 },
  media: { available: true, expiresAt: null },
  transcribeAgain: true,
  notesDraft: null,
  notesThinking: null,
};

test("the page draws the video itself once it has it, else what a list said, else nothing", () => {
  expect(videoView(detail, summary)).toEqual({ video: detail, complete: true });
  expect(videoView(undefined, undefined)).toBeNull();
  const view = videoView(undefined, summary);
  expect(view?.complete).toBe(false);
  // Everything the list knew is drawn as it is.
  expect(view?.video).toMatchObject(summary);
});

test("from a list's summary alone the page never concludes there is no audio", () => {
  // An upload plays from our own audio: whether that exists is only known with the full record.
  const fromList = videoView(undefined, summary);
  expect(fromList && playerKnown(fromList)).toBe(false);
  // The same video, known in full, without audio: now the player may say so.
  const noAudio = videoView({ ...detail, media: { available: false, expiresAt: null } }, undefined);
  expect(noAudio && playerKnown(noAudio)).toBe(true);
});

test("a platform's own player starts from the summary, without waiting", () => {
  for (const [platform, sourceUrl] of [
    ["bilibili", "https://www.bilibili.com/video/BV1ys411472E"],
    ["youtube", "https://www.youtube.com/watch?v=wjZofJX0v4M"],
    ["douyin", "https://www.douyin.com/video/7300000000000000000"],
  ] as const) {
    const view = videoView(undefined, { ...summary, platform, sourceUrl });
    expect({ platform, known: view && playerKnown(view) }).toEqual({ platform, known: true });
  }
  // A link we cannot embed falls back to our audio or the source link: that needs the record.
  const web = videoView(undefined, {
    ...summary,
    platform: "web",
    sourceUrl: "https://media.example.com/a.mp3",
  });
  expect(web && playerKnown(web)).toBe(false);
});

test("which transcript to read: the video's own word first, then the list's", () => {
  expect(knownTranscriptRevision(detail, summary)).toBe(4);
  expect(knownTranscriptRevision(undefined, summary)).toBe(3);
  expect(knownTranscriptRevision({ transcriptInfo: null }, summary)).toBeNull();
  expect(knownTranscriptRevision(undefined, undefined)).toBeUndefined();
});

test("a transcript is asked for when there is one, or when asking is the only way to know", () => {
  const queued = { state: "queued", position: 1 } as const;
  // The list says which revision there is, even while the video is being transcribed again.
  expect(transcriptReadable(undefined, { transcriptRevision: 3, transcript: queued })).toBe(true);
  // The list says there is none: nothing is asked, and nothing is claimed about the transcript.
  expect(transcriptReadable(undefined, { transcriptRevision: null, transcript: queued })).toBe(
    false,
  );
  // Opened from its address, nothing held: ask alongside everything else.
  expect(transcriptReadable(undefined, undefined)).toBe(true);
  // A list that does not say (an older server): a finished transcript is there, any other waits.
  expect(transcriptReadable(undefined, { transcript: { state: "ready" } })).toBe(true);
  expect(transcriptReadable(undefined, { transcript: queued })).toBe(false);
  // The video itself has the last word.
  expect(transcriptReadable({ transcriptInfo: null }, summary)).toBe(false);
  expect(transcriptReadable(detail, { transcriptRevision: null, transcript: queued })).toBe(true);
});

test("on a narrow screen 转录 and 笔记 each come back where they were left", () => {
  // Left at 2400, come back from 900 in the other: 2400 again (also when that is further down).
  expect(paneScrollTarget(2400, 900, 600)).toBe(2400);
  expect(paneScrollTarget(0, 900, 600)).toBe(0);
  // Shown for the first time from deep inside the other: its beginning, under the switch.
  expect(paneScrollTarget(undefined, 2400, 600)).toBe(600);
  // Shown for the first time while the page is still at the title: nothing moves.
  expect(paneScrollTarget(undefined, 120, 600)).toBe(120);
});
