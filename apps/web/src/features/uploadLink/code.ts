// The code of an upload link, `<origin>/u#<code>`. It lives in the fragment so no server log sees
// it; once read, it leaves the address bar too, so a screenshot or a shared tab does not carry it.
import { UploadLinkCode } from "@verbatim/contract";

const STORAGE_KEY = "verbatim.uploadLink";

/**
 * The code in a fragment, or null. Chat apps sometimes take trailing punctuation into a link
 * (`…#<code>。`): only the leading run of code characters counts, and it must be the whole code.
 */
export function codeFromHash(hash: string): string | null {
  const run = /^[A-Za-z0-9_-]*/.exec(hash.replace(/^#/, ""))?.[0] ?? "";
  return UploadLinkCode.safeParse(run).success ? run : null;
}

type Place = {
  location: Pick<Location, "hash" | "pathname" | "search">;
  history: Pick<History, "state" | "replaceState">;
  sessionStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
};

/**
 * The code this tab was opened with: the fragment's, else the one kept for the tab by
 * `hideLinkCode`. A fragment wins also when it is broken: a new, damaged link must not quietly
 * use the previous link's code.
 */
export function readLinkCode(place: Place = window): string | null {
  if (place.location.hash.length > 1) return codeFromHash(place.location.hash);
  try {
    return codeFromHash(place.sessionStorage.getItem(STORAGE_KEY) ?? "");
  } catch {
    return null;
  }
}

/**
 * Whether the tab was opened with no link at all: nothing after `/u`, and no code kept from
 * before. That is not a damaged link. The page was reached without its link, as when a chat app's
 * 「在浏览器打开」 hands another browser the address bar's `/u`, the code long moved out of it.
 */
export function openedWithoutLink(place: Place = window): boolean {
  return place.location.hash.length <= 1 && readLinkCode(place) === null;
}

/**
 * Moves the code from the address bar into this tab's sessionStorage, where a reload still finds
 * it: iOS Safari may reload the page after a big video is picked from the photo library. Nothing
 * to do (and safe to call again) once the fragment is gone.
 */
export function hideLinkCode(place: Place = window): void {
  const { hash, pathname, search } = place.location;
  if (hash.length <= 1) return;
  const code = codeFromHash(hash);
  try {
    if (code) place.sessionStorage.setItem(STORAGE_KEY, code);
    else place.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage refused: the page keeps the code in memory until it is reloaded.
  }
  place.history.replaceState(place.history.state, "", pathname + search);
}
