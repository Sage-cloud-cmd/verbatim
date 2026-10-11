import { expect, test } from "bun:test";
import { type PageFacts, safeToReload, shouldMoveOn, shouldReload } from "./newBuild";

test("a page that fails to load after a release reloads the tab once, not in a loop", () => {
  const now = Date.parse("2026-10-10T12:00:00Z");
  // Never reloaded for this: reload.
  expect(shouldReload(null, now)).toBe(true);
  // Reloaded a moment ago and the file is still missing: reloading again would only loop.
  expect(shouldReload(now - 2_000, now)).toBe(false);
  expect(shouldReload(now - 59_000, now)).toBe(false);
  // Hours later, in the same tab, another release: reload again.
  expect(shouldReload(now - 3 * 3_600_000, now)).toBe(true);
});

const now = Date.parse("2026-10-10T12:00:00Z");
const fresh = { reloadedTo: null, lastReloadAt: null, now };

test("a tab moves on only when the browser holds another build than the one it runs", () => {
  expect(shouldMoveOn({ ...fresh, running: "a", ready: "b" })).toBe(true);
  // The build it runs, or nothing heard from the worker yet.
  expect(shouldMoveOn({ ...fresh, running: "a", ready: "a" })).toBe(false);
  expect(shouldMoveOn({ ...fresh, running: "a", ready: null })).toBe(false);
  // Also in a tab that reloaded for an earlier release, long ago.
  const before = { reloadedTo: "a", lastReloadAt: now - 3 * 3_600_000, now };
  expect(shouldMoveOn({ ...before, running: "a", ready: null })).toBe(false);
  // Development: the page carries no build id, so there is nothing to compare.
  expect(shouldMoveOn({ ...fresh, running: null, ready: "b" })).toBe(false);
});

test("a tab that reloaded for a build and is still not on it does not reload for it again", () => {
  const hoursAgo = now - 3 * 3_600_000;
  const stuck = { running: "a", ready: "b", reloadedTo: "b", lastReloadAt: hoursAgo, now };
  expect(shouldMoveOn(stuck)).toBe(false);
  // The release after that one is another matter.
  expect(shouldMoveOn({ ...stuck, ready: "c" })).toBe(true);
  // But not seconds after a reload: that is the same trouble, not another release.
  expect(shouldMoveOn({ ...stuck, ready: "c", lastReloadAt: now - 5_000 })).toBe(false);
});

const quiet: PageFacts = {
  objects: false,
  open: false,
  uploading: false,
  typed: false,
  library: true,
  scrolled: false,
};

test("the library at rest reloads in the background; any page does when the person leaves it", () => {
  expect(safeToReload("hidden", quiet)).toBe(true);
  expect(safeToReload("navigated", quiet)).toBe(true);
});

test("nothing that would be lost or interrupted is reloaded over, at either moment", () => {
  const costly: (keyof PageFacts)[] = ["objects", "open", "uploading", "typed"];
  for (const fact of costly) {
    for (const moment of ["hidden", "navigated"] as const) {
      expect([fact, moment, safeToReload(moment, { ...quiet, [fact]: true })]).toEqual([
        fact,
        moment,
        false,
      ]);
    }
  }
});

test("a tab in the background keeps what it was in the middle of; leaving the page gives it up", () => {
  // A video (it may be playing), a guide half-way through: not the library.
  expect(safeToReload("hidden", { ...quiet, library: false })).toBe(false);
  // The library, read some way down.
  expect(safeToReload("hidden", { ...quiet, scrolled: true })).toBe(false);
  expect(safeToReload("navigated", { ...quiet, library: false, scrolled: true })).toBe(true);
});
