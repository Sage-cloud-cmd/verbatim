// Keeping a tab on the build the server has now, without anybody noticing. There are two ways a
// tab learns it is behind.
//
// The service worker (sw/sw.ts) says so: it has taken another build in, and a reload would open
// it. The tab reloads by itself, but only at a moment when that costs the person nothing: they
// have just left for another page, or the tab is in the background on the library, and nothing
// on it would be lost or interrupted.
//
// Or a file is gone: a page the tab had not loaded yet is no longer on the server (the server
// keeps one release back). Vite reports that as `vite:preloadError`; the tab loads afresh, after
// the worker has fetched the server's build, since a reload opens what the worker holds.
//
// Either way a reload that did not help is not tried again: the error is left to show.

import { askWorker } from "../sw/register";

const RELOADED_AT = "verbatim:reloaded-for-build";
const RELOADED_TO = "verbatim:reloaded-to-build";
/** A failure this soon after reloading for one is the same failure, not another release. */
const SAME_FAILURE_MS = 60_000;
/** How long a tab with a missing file waits for the worker to fetch the server's build. */
const WORKER_PATIENCE_MS = 8_000;

/** `lastReloadAt`: when this tab last reloaded itself, if it ever did. */
export function shouldReload(lastReloadAt: number | null, now: number): boolean {
  return lastReloadAt === null || now - lastReloadAt > SAME_FAILURE_MS;
}

/**
 * Whether this tab should move on: `running` is the build it runs, `ready` the build whose shell
 * the browser now holds, `reloadedTo` the build this tab last reloaded itself for.
 */
export function shouldMoveOn(tab: {
  running: string | null;
  ready: string | null;
  reloadedTo: string | null;
  lastReloadAt: number | null;
  now: number;
}): boolean {
  if (!tab.running || !tab.ready || tab.ready === tab.running) return false;
  // Reloaded for this build already and still not on it: once more would only loop.
  if (tab.reloadedTo === tab.ready) return false;
  return shouldReload(tab.lastReloadAt, tab.now);
}

/** `hidden`: nobody is looking at the tab. `navigated`: the person has just left for another page. */
export type Moment = "hidden" | "navigated";

/** What a reload would cost the person right now. */
export type PageFacts = {
  /** The page would ask before the tab is closed: an upload under way, an edit not saved. */
  objects: boolean;
  /** A dialog or sheet is open, or a message is on screen (it may carry an undo). */
  open: boolean;
  /** A file is on its way up, or held to be sent again. */
  uploading: boolean;
  /** A field holds something typed. */
  typed: boolean;
  /** The page is the library: the one page known to be in the middle of nothing by itself. */
  library: boolean;
  /** The page is scrolled away from its top. */
  scrolled: boolean;
};

export function safeToReload(moment: Moment, facts: PageFacts): boolean {
  if (facts.objects || facts.open || facts.uploading || facts.typed) return false;
  // Leaving a page gives up whatever it was in the middle of. A tab in the background keeps it:
  // a video may be playing to someone, a guide may be half-way through its steps, and they will
  // come back to the line they were reading. Only the library, at its top, has nothing to keep.
  return moment === "navigated" || (facts.library && !facts.scrolled);
}

/** Inputs that hold a choice, not text. */
const NOT_TEXT = new Set(["checkbox", "radio", "hidden", "button", "submit", "reset", "range"]);

function pageFacts(page: { uploading: boolean; library: boolean }): PageFacts {
  // Asked the way the browser asks before closing a tab: whatever guards against that (an
  // upload, the notes editor, a sheet with something to lose) answers here too.
  const asked = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(asked);
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea",
  );
  return {
    objects: asked.defaultPrevented,
    open: document.querySelector("dialog[open], .toast") !== null,
    ...page,
    typed: [...fields].some((field) => !NOT_TEXT.has(field.type) && field.value !== ""),
    scrolled: window.scrollY > 0,
  };
}

/** What this tab remembers of reloading itself; null when it has nowhere to remember it. */
function memory(): { at: number | null; to: string | null } | null {
  try {
    const at = Number(sessionStorage.getItem(RELOADED_AT));
    return { at: at > 0 ? at : null, to: sessionStorage.getItem(RELOADED_TO) };
  } catch {
    return null;
  }
}

/** False when it cannot be remembered: without that there is no telling a loop, so no reload. */
function remember(to: string | null): boolean {
  try {
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    if (to) sessionStorage.setItem(RELOADED_TO, to);
    return true;
  } catch {
    return false;
  }
}

export function installBuildReload(page: {
  /** The build this tab runs; null in development. */
  running: string | null;
  uploading: () => boolean;
  /** Whether the page showing is the library. */
  onLibrary: () => boolean;
  /**
   * Calls `listener` each time the person has just left for another page, once the address bar
   * shows that page: a reload then opens where they were going.
   */
  onNavigated: (listener: () => void) => void;
}): { shellReady: (build: string) => void } {
  let ready: string | null = null;

  function consider(moment: Moment) {
    const reloaded = memory();
    if (!reloaded) return;
    const tab = { running: page.running, ready, reloadedTo: reloaded.to };
    if (!shouldMoveOn({ ...tab, lastReloadAt: reloaded.at, now: Date.now() })) return;
    const facts = pageFacts({ uploading: page.uploading(), library: page.onLibrary() });
    if (!safeToReload(moment, facts)) return;
    if (remember(ready)) window.location.reload();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") consider("hidden");
  });
  page.onNavigated(() => consider("navigated"));

  window.addEventListener("vite:preloadError", (event) => {
    const reloaded = memory();
    if (!reloaded || !shouldReload(reloaded.at, Date.now()) || !remember(null)) return;
    event.preventDefault();
    const reload = () => window.location.reload();
    // The worker already holds another build: that is what a reload opens. Else it is asked to
    // fetch the server's first (without a worker the answer is immediate).
    if (ready && ready !== page.running) reload();
    else void askWorker(WORKER_PATIENCE_MS).finally(reload);
  });

  return {
    /** The worker holds the shell of `build` now. */
    shellReady(build) {
      ready = build;
      if (document.visibilityState === "hidden") consider("hidden");
    },
  };
}
