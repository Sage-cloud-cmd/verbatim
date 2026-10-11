import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { Segment, TextSoFar, VideoDetail, VideoSummary } from "@verbatim/contract";
import { knownTranscriptRevision, textSoFarQuery, transcriptReadable } from "../../api/queries";
import {
  foldTextSoFar,
  paneScrollTarget,
  playerKnown,
  soFarLine,
  type TextSoFarHeld,
  videoView,
  whichText,
} from "./view";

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

// ---------------------------------------------------------------- text so far

/** Sentences `from`…`to` (exclusive) of a talk, four seconds each. */
const said = (from: number, to: number, word = "第"): Segment[] =>
  Array.from({ length: to - from }, (_, i) => ({
    index: from + i,
    startMs: (from + i) * 4_000,
    endMs: (from + i + 1) * 4_000,
    text: `${word} ${from + i + 1} 句。`,
  }));

/** An answer as the server gives it; positions are the server's own and say nothing here. */
const answer = (segments: Segment[], rest: Partial<TextSoFar> = {}): TextSoFar => ({
  segments,
  next: 9_000_000 + (segments.at(-1)?.index ?? -1) + 1,
  fromStart: false,
  coveredMs: segments.at(-1)?.endMs ?? 0,
  durationMs: 36 * 60_000,
  transcriptRevision: null,
  ...rest,
});

const gone = { segments: [], next: 0, fromStart: true, coveredMs: 0 };
const texts = (held: TextSoFarHeld) => held.segments.map((s) => s.text);

test("text so far: answers are added at the end of what is held, and what is held is left as it is", () => {
  const first = foldTextSoFar(undefined, answer(said(0, 3), { fromStart: true }));
  expect(first).toEqual({
    segments: said(0, 3),
    next: 9_000_003,
    coveredMs: 12_000,
    durationMs: 36 * 60_000,
    transcriptRevision: null,
  });
  // Nothing new: the very same thing is held, so nothing on screen is drawn again.
  expect(foldTextSoFar(first, answer([], { next: first.next, coveredMs: 12_000 }))).toBe(first);

  const more = foldTextSoFar(first, answer(said(3, 5)));
  expect(texts(more)).toEqual(texts({ ...first, segments: said(0, 5) }));
  expect(more).toMatchObject({ next: 9_000_005, coveredMs: 20_000 });
  // The sentences already on screen are the same ones, not copies that read the same.
  for (const [i, sentence] of first.segments.entries()) expect(more.segments[i]).toBe(sentence);
});

test("text so far: another text replaces what is held; one that was given up leaves nothing", () => {
  const held = foldTextSoFar(undefined, answer(said(0, 4), { fromStart: true }));
  // The backup recognizer has started over and already has two sentences of its own.
  const again = foldTextSoFar(held, answer(said(0, 2, "备用"), { fromStart: true }));
  expect(texts(again)).toEqual(["备用 1 句。", "备用 2 句。"]);
  expect(again.next).toBe(9_000_002);
  // It has started over and has nothing yet, or the transcription failed: nothing is held.
  expect(foldTextSoFar(held, answer([], gone))).toEqual({
    segments: [],
    next: 0,
    coveredMs: 0,
    durationMs: 36 * 60_000,
    transcriptRevision: null,
  });
});

test("text so far: when the transcript is stored, what is held stays to be swapped for it", () => {
  const held = foldTextSoFar(undefined, answer(said(0, 4), { fromStart: true }));
  const stored = foldTextSoFar(held, answer([], { ...gone, transcriptRevision: 1 }));
  expect(stored).toEqual({ ...held, transcriptRevision: 1 });
  // Asked again before the swap: the same thing still.
  expect(foldTextSoFar(stored, answer([], { ...gone, transcriptRevision: 1 }))).toBe(stored);
  // With nothing held there is nothing to keep: only the news that a transcript is there.
  expect(foldTextSoFar(undefined, answer([], { ...gone, transcriptRevision: 1 }))).toMatchObject({
    segments: [],
    next: 0,
    transcriptRevision: 1,
  });
});

test("text so far: an answer that does not carry on from what is held is never patched in", () => {
  const held = foldTextSoFar(undefined, answer(said(0, 3), { fromStart: true }));
  const nothing = { segments: [], next: 0, coveredMs: 0 };
  // A sentence missing, one twice, a "start" that is not one, a stand that is not ours: what is
  // held goes, and the next request (`after` 0) reads the text from its beginning.
  expect(foldTextSoFar(held, answer(said(4, 6)))).toMatchObject(nothing);
  expect(foldTextSoFar(held, answer(said(2, 5)))).toMatchObject(nothing);
  expect(foldTextSoFar(held, answer(said(1, 4), { fromStart: true }))).toMatchObject(nothing);
  expect(foldTextSoFar(held, answer([], { next: 9_000_009 }))).toMatchObject(nothing);
  expect(foldTextSoFar(undefined, answer(said(3, 5)))).toMatchObject(nothing);
});

test("which text the pane reads: the transcript when there is one, the text so far only while transcribing and until the swap", () => {
  const partial = { segments: said(0, 3) };
  const none = { revision: null };
  // Being transcribed, and nothing but the text so far to read.
  expect(whichText(undefined, partial, "transcribing")).toBe("soFar");
  expect(whichText(none, partial, "transcribing")).toBe("soFar");
  // Ready, its transcript not read yet: the text so far stays until it is.
  expect(whichText(none, partial, "ready")).toBe("soFar");
  expect(whichText({ revision: 1 }, partial, "ready")).toBe("transcript");
  // A transcript that can be read is read, whatever else is going on.
  expect(whichText({ revision: 2 }, partial, "transcribing")).toBe("transcript");
  // Failed, queued again, fetching: what is still held belongs to an attempt that is over.
  for (const state of ["failed", "queued", "fetching"] as const) {
    expect({ state, reads: whichText(none, partial, state) }).toEqual({
      state,
      reads: "transcript",
    });
  }
  // Nothing recognised yet.
  expect(whichText(undefined, { segments: [] }, "transcribing")).toBe("transcript");
  expect(whichText(undefined, undefined, "transcribing")).toBe("transcript");
});

test("the line under the text so far says how far it reaches and of how much", () => {
  const held = { coveredMs: 16 * 60_000, durationMs: 36 * 60_000, transcriptRevision: null };
  expect(soFarLine(held)).toBe("后面的还在识别…（已出到 16:00，共 36:00）");
  expect(soFarLine({ ...held, coveredMs: 3_725_000, durationMs: 3 * 3_600_000 })).toBe(
    "后面的还在识别…（已出到 1:02:05，共 3:00:00）",
  );
  expect(soFarLine({ ...held, durationMs: null })).toBe("后面的还在识别…（已出到 16:00）");
  // The transcript is stored (the answer said so, or the video does): the wait is for the swap.
  expect(soFarLine({ ...held, transcriptRevision: 1 })).toBe("识别完了，正在换成完整的转录…");
  expect(soFarLine(held, true)).toBe("识别完了，正在换成完整的转录…");
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the text so far is read on from where the page stands: each request asks only for what is new", async () => {
  // The server's side of it: three sentences, two more by the third request.
  const seen: string[] = [];
  globalThis.fetch = (async (input: string) => {
    seen.push(input);
    const after = Number(new URL(input, "https://verbatim.test").searchParams.get("after") ?? 0);
    const body =
      after === 0
        ? answer(said(0, 3), { fromStart: true })
        : seen.length < 3
          ? answer([], { next: after, coveredMs: 12_000 })
          : answer(said(3, 5));
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const query = { ...textSoFarQuery("v1", 0, foldTextSoFar), refetchInterval: false as const };
  // The pane holds on to it while it is open.
  const pane = new QueryObserver(client, query);
  const close = pane.subscribe(() => {});
  try {
    await pane.refetch();
    await pane.refetch();
    const read = await pane.refetch();
    const so = "/api/videos/v1/transcript/so-far";
    expect(seen).toEqual([`${so}?after=0`, `${so}?after=9000003`, `${so}?after=9000003`]);
    expect(read.data && texts(read.data)).toEqual(said(0, 5).map((s) => s.text));
    expect(read.data?.next).toBe(9_000_005);
    // Another stretch of transcribing, and another video, each start from nothing of their own.
    for (const [id, stretch] of [
      ["v1", 1],
      ["v2", 0],
    ] as const) {
      const other = new QueryObserver(client, {
        ...textSoFarQuery(id, stretch, foldTextSoFar),
        refetchInterval: false,
      });
      const done = other.subscribe(() => {});
      await other.refetch();
      done();
      expect(seen.at(-1)).toBe(`/api/videos/${id}/transcript/so-far?after=0`);
    }
  } finally {
    close();
  }
});
