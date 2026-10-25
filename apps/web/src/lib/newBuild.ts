// Keeping a tab on the build the server has now, without anybody noticing. There are two ways a
// tab learns it is behind.
//
// The service worker (sw/sw.ts) says so: it has taken another build in, and a reload would open
// it. The tab reloads by itself, but only at a moment when that costs the person nothing: the tab
// is in the background on the library, not scrolled further than is kept (it then comes back with
// every page it had loaded and at the place it was scrolled to: api/persist.ts, the router's
// scroll restoration), and nothing on it would be lost or interrupted. Otherwise the next opening
// of the app is on the new build. Never on a click: a click into a video would become a whole page
// load, and going back from it would find the library rebuilt from scratch.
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
  /**
   * The page is the library, and a reload brings it back as it was (every page it had loaded,
   * scrolled to the same place: no deeper than is kept). It plays nothing.
   */
  library: boolean;
};

/** Whether a tab in the background may reload onto the new build now. */
export function safeToReload(facts: PageFacts): boolean {
  if (facts.objects || facts.open || facts.uploading || facts.typed) return false;
  // A tab in the background keeps what it was in the middle of: a video may be playing to
  // someone, a guide may be half-way through its steps, and they will come back to the line they
  // were reading. Only the library has nothing of the kind.
  return facts.library;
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
  /** Whether the page showing is the library, and would come back as it is (see `PageFacts`). */
  onLibrary: () => boolean;
  /** Writes what the page keeps for the next visit (the reload opens on it); settles when done. */
  keep: () => Promise<void>;
}): { shellReady: (build: string) => void } {
  let ready: string | null = null;
  let reloading = false;

  /** Whether the tab, put away, would move on to the new build at no cost to the person. */
  function due(): boolean {
    if (document.visibilityState !== "hidden") return false;
    const reloaded = memory();
    if (!reloaded) return false;
    const tab = { running: page.running, ready, reloadedTo: reloaded.to };
    if (!shouldMoveOn({ ...tab, lastReloadAt: reloaded.at, now: Date.now() })) return false;
    return safeToReload(pageFacts({ uploading: page.uploading(), library: page.onLibrary() }));
  }

  async function consider() {
    if (reloading || !due()) return;
    reloading = true;
    // The library's pages are written first: the reload opens on them, at the same place.
    await page.keep().catch(() => undefined);
    // Looked at again in the meantime, or something started: another time.
    if (due() && remember(ready)) window.location.reload();
    else reloading = false;
  }

  document.addEventListener("visibilitychange", () => void consider());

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
      void consider();
    },
  };
}
