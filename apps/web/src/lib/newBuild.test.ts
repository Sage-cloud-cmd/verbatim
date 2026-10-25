import { afterAll, beforeEach, expect, test } from "bun:test";
import { openPage } from "../testing/page";
import {
  installBuildReload,
  type PageFacts,
  safeToReload,
  shouldMoveOn,
  shouldReload,
} from "./newBuild";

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
};

test("the library in the background reloads onto the new build", () => {
  expect(safeToReload(quiet)).toBe(true);
});

test("nothing that would be lost or interrupted is reloaded over", () => {
  const costly: (keyof PageFacts)[] = ["objects", "open", "uploading", "typed"];
  for (const fact of costly) {
    expect([fact, safeToReload({ ...quiet, [fact]: true })]).toEqual([fact, false]);
  }
});

test("a video or a guide in the background keeps what it was in the middle of", () => {
  expect(safeToReload({ ...quiet, library: false })).toBe(false);
});

// ---------------------------------------------------------------- the tab itself

const page = await openPage();
const scope = globalThis as unknown as Record<string, unknown>;
const stored = new Map<string, string>();
const before = { Event: scope.Event, sessionStorage: scope.sessionStorage };
// The page's own events (the tab asks itself `beforeunload`), and a tab's storage.
const PageEvent = (page.window as unknown as { Event: typeof Event }).Event;
scope.Event = PageEvent;
scope.sessionStorage = {
  getItem: (name: string) => stored.get(name) ?? null,
  setItem: (name: string, value: string) => void stored.set(name, value),
};
afterAll(async () => {
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete scope[name];
    else scope[name] = value;
  }
  await page.close();
});
let reloads = 0;
const location = Object.getOwnPropertyDescriptor(page.window, "location");
Object.defineProperty(page.window, "location", {
  configurable: true,
  writable: true,
  value: { reload: () => void reloads++ },
});
afterAll(() => {
  if (location) Object.defineProperty(page.window, "location", location);
  else delete (page.window as unknown as Record<string, unknown>).location;
});
let visibility: "visible" | "hidden" = "visible";
Object.defineProperty(page.document, "visibilityState", {
  configurable: true,
  get: () => visibility,
});
function setVisibility(next: "visible" | "hidden") {
  visibility = next;
  page.document.dispatchEvent(new PageEvent("visibilitychange"));
}

/** A tab running build `a`, on the library unless told otherwise. */
function runningTab(library = true) {
  const kept: string[] = [];
  let finish: () => void = () => undefined;
  const builds = installBuildReload({
    running: "a",
    uploading: () => false,
    onLibrary: () => library,
    keep: () => {
      kept.push("keep");
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  return {
    builds,
    kept,
    /** What the page keeps has been written. */
    finishKeeping: () => page.settle(() => finish()),
    hide: () => page.settle(() => setVisibility("hidden")),
    show: () => page.settle(() => setVisibility("visible")),
  };
}

beforeEach(() => {
  reloads = 0;
  stored.clear();
  visibility = "visible";
});

test("a new build waits while the tab is looked at, then the library reloads once put away", async () => {
  const tab = runningTab();
  await page.settle(() => tab.builds.shellReady("b"));
  // In front of the person: nothing happens, whatever they click.
  expect([tab.kept, reloads]).toEqual([[], 0]);

  await tab.hide();
  // What the library holds is written first; only then does the tab reload onto the new build.
  expect([tab.kept, reloads]).toEqual([["keep"], 0]);
  await tab.finishKeeping();
  expect(reloads).toBe(1);
});

test("a tab looked at again while it was writing does not reload under the person", async () => {
  const tab = runningTab();
  await page.settle(() => tab.builds.shellReady("b"));
  await tab.hide();
  await tab.show();
  await tab.finishKeeping();
  expect(reloads).toBe(0);
});

test("a video page put away keeps playing on the build it has", async () => {
  const tab = runningTab(false);
  await page.settle(() => tab.builds.shellReady("b"));
  await tab.hide();
  expect([tab.kept, reloads]).toEqual([[], 0]);
});

test("a build that turns up while the library is in the background is moved to then", async () => {
  const tab = runningTab();
  await tab.hide();
  expect(tab.kept).toEqual([]);
  await page.settle(() => tab.builds.shellReady("b"));
  await tab.finishKeeping();
  expect(reloads).toBe(1);
});
