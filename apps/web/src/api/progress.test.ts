import { afterEach, expect, test } from "bun:test";
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import type { VideoDetail, VideoSummary } from "@verbatim/contract";
import { videoItem, videosOf } from "./items";
import {
  keepProgress,
  LIST_POLL_MS,
  openPollMs,
  seriesMoved,
  seriesPollMs,
  settledIds,
} from "./progress";
import { activeVideosQuery, followActive, keys, type ListPage, videoQuery } from "./queries";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const base: VideoSummary = {
  id: "v1",
  title: "讲座",
  platform: "web",
  sourceUrl: "https://media.example.com/a.mp3",
  durationMs: 60_000,
  createdAt: "2026-09-01T00:00:00.000Z",
  transcript: { state: "ready" },
  notes: { state: "ready", edited: false, stale: false },
  coverUrl: null,
};
const video = (id: string, more: Partial<VideoSummary> = {}): VideoSummary => ({
  ...base,
  id,
  ...more,
});
const transcribing = (progress: number) =>
  ({ transcript: { state: "transcribing", progress }, notes: { state: "waiting" } }) as const;
const detailOf = (summary: VideoSummary, more: Partial<VideoDetail> = {}): VideoDetail => ({
  ...summary,
  language: null,
  transcriptInfo: null,
  media: { available: false, expiresAt: null },
  transcribeAgain: true,
  notesDraft: null,
  notesThinking: null,
  ...more,
});

test("the open video is asked about every second while anything about it is moving", () => {
  const moving = (more: Partial<VideoSummary>) => openPollMs(detailOf(video("v1", more)));
  expect(
    moving({ transcript: { state: "queued", position: 2 }, notes: { state: "waiting" } }),
  ).toBe(1_000);
  expect(moving({ transcript: { state: "fetching" }, notes: { state: "waiting" } })).toBe(1_000);
  expect(moving(transcribing(40))).toBe(1_000);
  // Notes merely queued: their first words are a second or two away.
  expect(moving({ notes: { state: "queued" } })).toBe(1_000);
  expect(moving({ notes: { state: "generating", progress: 10 } })).toBe(1_000);
  // Nothing moving: not asked again.
  expect(moving({})).toBe(false);
  expect(
    moving({ transcript: { state: "failed", error: { code: "asr_failed", detail: null } } }),
  ).toBe(false);
  expect(openPollMs(undefined)).toBe(false);
});

test("a finished text whose speakers are still to come is looked at now and then", () => {
  const info = { origin: "asr", engine: null, segmentCount: 3, revision: 1 } as const;
  const pending = detailOf(video("v1"), { transcriptInfo: { ...info, speakersPending: true } });
  expect(openPollMs(pending)).toBe(3_000);
  expect(openPollMs(detailOf(video("v1"), { transcriptInfo: info }))).toBe(false);
});

test("a video shown as under way that the server no longer lists as such has finished", () => {
  const shown = [video("a", transcribing(90)), video("b", transcribing(10)), video("done")];
  expect(settledIds(shown, [video("b", transcribing(20))])).toEqual(["a"]);
  expect(settledIds(shown, [video("a"), video("b")])).toEqual([]);
  // What was not under way to begin with is not "finished" by being absent.
  expect(settledIds([video("done")], [])).toEqual([]);
});

test("a later answer never shows less progress for the same step", () => {
  expect(
    keepProgress(video("a", transcribing(40)), video("a", transcribing(35))).transcript,
  ).toEqual({
    state: "transcribing",
    progress: 40,
  });
  expect(
    keepProgress(video("a", transcribing(40)), video("a", transcribing(55))).transcript,
  ).toEqual({
    state: "transcribing",
    progress: 55,
  });
  const writing = (progress: number) => video("a", { notes: { state: "generating", progress } });
  expect(keepProgress(writing(60), writing(20)).notes).toEqual({
    state: "generating",
    progress: 60,
  });
  // Another step is another count: a new transcription starts from what the server says.
  expect(keepProgress(video("a"), video("a", transcribing(0))).transcript).toEqual({
    state: "transcribing",
    progress: 0,
  });
  expect(keepProgress(undefined, video("a", transcribing(5))).transcript).toMatchObject({
    progress: 5,
  });
});

test("the share of the audio that has arrived does not go back, nor get lost", () => {
  const fetching = (progress?: number | null) =>
    video("a", { transcript: { state: "fetching", progress } });
  expect(keepProgress(fetching(60), fetching(40)).transcript).toEqual({
    state: "fetching",
    progress: 60,
  });
  expect(keepProgress(fetching(60), fetching(75)).transcript).toEqual({
    state: "fetching",
    progress: 75,
  });
  // An answer that does not know the share keeps the one already shown.
  expect(keepProgress(fetching(60), fetching(null)).transcript).toEqual({
    state: "fetching",
    progress: 60,
  });
  // Unknown all along stays unknown.
  expect(keepProgress(fetching(), fetching(null)).transcript).toEqual({
    state: "fetching",
    progress: null,
  });
});

function clientShowing(videos: VideoSummary[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData<InfiniteData<ListPage>>(keys.videoList(undefined, "newest"), {
    pages: [
      { items: videos.map(videoItem), nextCursor: null, total: videos.length, sort: "newest" },
    ],
    pageParams: [undefined],
  });
  client.setQueryData(keys.categories, { total: 1, active: 1, failed: 0, untagged: 1, tags: [] });
  return client;
}
const shownIn = (client: QueryClient) =>
  videosOf(
    client.getQueryData<InfiniteData<ListPage>>(keys.videoList(undefined, "newest"))?.pages[0]
      ?.items ?? [],
  );
const refreshed = (client: QueryClient) => ({
  list: client.getQueryState(keys.videoList(undefined, "newest"))?.isInvalidated,
  counts: client.getQueryState(keys.categories)?.isInvalidated,
});

test("what the server says about the videos under way goes into the cards, and nothing is refetched", () => {
  const client = clientShowing([video("a", transcribing(35)), video("z")]);
  client.setQueryData(keys.video("a"), detailOf(video("a", transcribing(35))));
  followActive(client, [video("a", transcribing(50))]);
  expect(shownIn(client)?.map((v) => v.transcript)).toEqual([
    { state: "transcribing", progress: 50 },
    { state: "ready" },
  ]);
  // The video's own page, if it is held, moves with its card.
  expect(client.getQueryData<VideoDetail>(keys.video("a"))?.transcript).toEqual({
    state: "transcribing",
    progress: 50,
  });
  expect(refreshed(client)).toEqual({ list: false, counts: false });
});

test("when a video under way is no longer among them, the lists and counts are refreshed once", () => {
  const client = clientShowing([video("a", transcribing(90)), video("b", transcribing(10))]);
  client.setQueryData(keys.video("a"), detailOf(video("a", transcribing(90))));
  followActive(client, [video("b", transcribing(30))]);
  expect(refreshed(client)).toEqual({ list: true, counts: true });
  expect(client.getQueryState(keys.video("a"))?.isInvalidated).toBe(true);
  // The one still under way keeps moving in place.
  expect(shownIn(client)?.[1]?.transcript).toEqual({ state: "transcribing", progress: 30 });
});

test("all videos under way are asked about in one request", async () => {
  const seen: string[] = [];
  globalThis.fetch = (async (url: string) => {
    seen.push(url);
    return new Response(
      JSON.stringify({ items: [video("a", transcribing(60))], nextCursor: null, total: 1 }),
      { headers: { "Content-Type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  const client = clientShowing([video("a", transcribing(35)), video("b", transcribing(5))]);
  await client.fetchQuery(activeVideosQuery);
  expect(seen).toEqual(["/api/videos?limit=100&category=active&sort=newest"]);
  expect(shownIn(client)?.[0]?.transcript).toEqual({ state: "transcribing", progress: 60 });
  // "b" was under way and is not in the answer: it has finished.
  expect(refreshed(client).list).toBe(true);
});

test("an answer about the open video also moves its card, and its end refreshes the lists", async () => {
  let answer = detailOf(video("a", transcribing(70)));
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(answer), {
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
  const client = clientShowing([video("a", transcribing(35))]);
  await client.fetchQuery(videoQuery("a"));
  expect(shownIn(client)?.[0]?.transcript).toEqual({ state: "transcribing", progress: 70 });
  expect(refreshed(client).list).toBe(false);

  answer = detailOf(video("a"));
  await client.fetchQuery({ ...videoQuery("a"), staleTime: 0 });
  expect(shownIn(client)?.[0]?.transcript).toEqual({ state: "ready" });
  expect(refreshed(client)).toEqual({ list: true, counts: true });
});

// ---------------------------------------------------------------- series cards

const shownSeries = (active: number) => [
  { id: "s", parts: { inLibrary: 9, ready: 9 - active, active, failed: 0 } },
];
const partOf = (id: string, series = "s") => ({
  id,
  series: { id: series, title: "整套课", index: 1, total: 9 },
});

test("a series card is refreshed when one of its parts settles or starts, not on every answer", () => {
  // Same parts under way as last time: nothing to refresh.
  expect(
    seriesMoved(shownSeries(2), [partOf("a"), partOf("b")], [partOf("b"), partOf("a")], true),
  ).toBe(false);
  // One of them is done.
  expect(seriesMoved(shownSeries(2), [partOf("a"), partOf("b")], [partOf("b")], true)).toBe(true);
  // A new one started (queued from elsewhere).
  expect(seriesMoved(shownSeries(1), [partOf("a")], [partOf("a"), partOf("c")], true)).toBe(true);
  // A part of a series the page does not show is none of its business.
  expect(
    seriesMoved(shownSeries(1), [partOf("a"), partOf("x", "other")], [partOf("a")], true),
  ).toBe(false);
});

test("a card that counts parts under way while none is, is refreshed, unless the answer was cut short", () => {
  // First answer (nothing before it): the card says 2 under way, the server none.
  expect(seriesMoved(shownSeries(2), undefined, [], true)).toBe(true);
  expect(seriesMoved(shownSeries(2), undefined, [partOf("a")], true)).toBe(false);
  // A list cut at its limit may have left them out.
  expect(seriesMoved(shownSeries(2), undefined, [], false)).toBe(false);
  expect(seriesMoved(shownSeries(0), undefined, [], true)).toBe(false);
});

test("a series' page is asked again while a part is worked on or its overview is on its way", () => {
  const overview = (state: "ready" | "waiting" | "writing" | "none") => ({
    state,
    markdown: null,
    stale: false,
    updatedAt: null,
    model: null,
    error: null,
  });
  const parts = (...states: number[]) =>
    states.map((progress, index) => ({
      index: index + 1,
      notes: null,
      video: video(`p${index}`, progress === 100 ? {} : transcribing(progress)),
    }));
  expect(seriesPollMs({ parts: parts(100, 100), overview: overview("ready") })).toBe(false);
  expect(seriesPollMs({ parts: parts(100, 40), overview: overview("ready") })).toBe(LIST_POLL_MS);
  expect(seriesPollMs({ parts: parts(100), overview: overview("writing") })).toBe(LIST_POLL_MS);
  expect(seriesPollMs({ parts: parts(100), overview: overview("waiting") })).toBe(LIST_POLL_MS);
  expect(seriesPollMs(undefined)).toBe(false);
});
