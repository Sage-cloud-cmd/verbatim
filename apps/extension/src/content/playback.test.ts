import { expect, test } from "bun:test";
import { pickVideo } from "./playback";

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
