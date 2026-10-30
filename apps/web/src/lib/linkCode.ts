// A link whose code is its only credential: `<origin>/u#<code>` (an upload link) or
// `<origin>/join#<code>` (an invitation). The code lives in the fragment so no server log sees it;
// once read, it leaves the address bar too, so a screenshot or a shared tab does not carry it.

type Place = {
  location: Pick<Location, "hash" | "pathname" | "search">;
  history: Pick<History, "state" | "replaceState">;
  sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
};

/**
 * One kind of link's code: what it looks like (`shape`, from the contract) and where a tab keeps it
 * (`storageKey`). Each kind has its own key, so one kind's code is never sent as another's.
 */
export function linkCode(
  storageKey: string,
  shape: { safeParse(text: string): { success: boolean } },
) {
  /**
   * The code in a fragment, or null. Chat apps sometimes take trailing punctuation into a link
   * (`…#<code>。`): only the leading run of code characters counts, and it must be the whole code.
   */
  function fromHash(hash: string): string | null {
    const run = /^[A-Za-z0-9_-]*/.exec(hash.replace(/^#/, ""))?.[0] ?? "";
    return shape.safeParse(run).success ? run : null;
  }

  /**
   * The code this tab was opened with: the fragment's, else the one kept for the tab by `hide`. A
   * fragment wins also when it is broken: a new, damaged link must not quietly use the previous
   * link's code.
   */
  function read(place: Place = window): string | null {
    if (place.location.hash.length > 1) return fromHash(place.location.hash);
    try {
      return fromHash(place.sessionStorage.getItem(storageKey) ?? "");
    } catch {
      return null;
    }
  }

  /**
   * Moves the code from the address bar into this tab's sessionStorage, where a reload still finds
   * it: iOS Safari may reload the page after a big video is picked from the photo library. Nothing
   * to do (and safe to call again) once the fragment is gone.
   */
  function hide(place: Place = window): void {
    const { hash, pathname, search } = place.location;
    if (hash.length <= 1) return;
    const code = fromHash(hash);
    try {
      if (code) place.sessionStorage.setItem(storageKey, code);
      else place.sessionStorage.removeItem(storageKey);
    } catch {
      // Storage refused: the page keeps the code in memory until it is reloaded.
    }
    place.history.replaceState(place.history.state, "", pathname + search);
  }

  /** Drops the code kept for the tab, once the link has done its job. */
  function forget(place: Pick<Place, "sessionStorage"> = window): void {
    try {
      place.sessionStorage.removeItem(storageKey);
    } catch {
      // Nothing was kept.
    }
  }

  return { fromHash, read, hide, forget };
}
