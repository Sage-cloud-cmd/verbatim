// After a release, a tab opened before it still names the old build's files. A page it had not
// loaded yet is gone from the server, and opening it fails. Vite reports that as
// `vite:preloadError`; loading the tab afresh picks up the new build. Once only: when the same
// failure comes straight back, reloading is not the cure, and the error is left to show.

const KEY = "verbatim:reloaded-for-build";
/** A failure this soon after reloading for one is the same failure, not another release. */
const SAME_FAILURE_MS = 60_000;

/** `lastReloadAt`: when this tab last reloaded itself for a missing file, if it ever did. */
export function shouldReload(lastReloadAt: number | null, now: number): boolean {
  return lastReloadAt === null || now - lastReloadAt > SAME_FAILURE_MS;
}

export function installBuildReload(): void {
  window.addEventListener("vite:preloadError", (event) => {
    try {
      const stored = Number(sessionStorage.getItem(KEY));
      if (!shouldReload(stored > 0 ? stored : null, Date.now())) return;
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch {
      // Nothing to remember the reload in: without that there is no telling a loop, so no reload.
      return;
    }
    event.preventDefault();
    window.location.reload();
  });
}
