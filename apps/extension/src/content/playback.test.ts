import { expect, test } from "bun:test";
import { pickVideo, videoHasPlayed } from "./playback";

test("a page's video has played once some of it has, even when it is paused now", () => {
  const page = (...videos: { played: number; currentTime: number }[]) =>
    ({
      querySelectorAll: () =>
        videos.map((video) => ({
          played: { length: video.played },
          currentTime: video.currentTime,
        })),
    }) as unknown as Document;
  expect(videoHasPlayed(page())).toBe(false);
  expect(videoHasPlayed(page({ played: 0, currentTime: 0 }))).toBe(false);
  // Played a little and paused, or moved on to a later point: it has started.
  expect(videoHasPlayed(page({ played: 0, currentTime: 0 }, { played: 1, currentTime: 0 }))).toBe(
    true,
  );
  expect(videoHasPlayed(page({ played: 0, currentTime: 4.2 }))).toBe(true);
});

test("seeking picks the page's real video, not the first in the document", () => {
  const paused = (visibleArea: number, area = visibleArea) => ({
    playing: false,
    visibleArea,
    area,
  });
  // A feed: a large preloaded video paused, the one playing smaller.
  expect(pickVideo([paused(500_000), { playing: true, visibleArea: 200_000, area: 200_000 }])).toBe(
    1,
  );
  // Nothing playing: the largest one on screen.
  expect(pickVideo([paused(0, 900_000), paused(100_000), paused(300_000)])).toBe(2);
  // Scrolled away from all of them: the largest anywhere.
  expect(pickVideo([paused(0, 10_000), paused(0, 400_000)])).toBe(1);
  expect(pickVideo([])).toBe(-1);
});
