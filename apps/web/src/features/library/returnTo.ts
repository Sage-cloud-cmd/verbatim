// Where "back to the library" leads. When the library is the page this tab showed just before,
// the arrow goes back in history: the same category, order, search and scroll position, and no
// new history entry. When the page was opened some other way (its address, a reload, a toast),
// it goes to the library in the category and order last used. A part of a series leads back to
// its series' page instead, by the same rule.
import { type LibrarySearch, parseLibrarySearch } from "./shelf";

export type BackTarget =
  | { kind: "history" }
  | { kind: "library"; search: LibrarySearch }
  | { kind: "series"; id: string };

const LIBRARY = "/";
const seriesPath = (id: string) => `/series/${id}`;

/**
 * `trail`: the path this tab showed at each place in its history, as far as this page saw.
 * `seriesId`: the series the page's video is part of, whose page the arrow leads to.
 */
export function backTarget(
  trail: ReadonlyMap<number, string>,
  index: number,
  lastUsed: LibrarySearch,
  seriesId?: string | null,
): BackTarget {
  const before = trail.get(index - 1);
  if (seriesId)
    return before === seriesPath(seriesId) ? { kind: "history" } : { kind: "series", id: seriesId };
  return before === LIBRARY ? { kind: "history" } : { kind: "library", search: lastUsed };
}

const KEY = "verbatim:library";
const trail = new Map<number, string>();
let lastUsed: LibrarySearch = {};
try {
  const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
  if (stored && typeof stored === "object") lastUsed = filtersOf(stored as Record<string, unknown>);
} catch {
  // No storage (private window, a test): start from the plain library.
}

/** The category and order of a library address; the search term is not something to return to. */
function filtersOf(search: Record<string, unknown>): LibrarySearch {
  const { category, sort } = parseLibrarySearch(search);
  return { ...(category ? { category } : {}), ...(sort ? { sort } : {}) };
}

/** Called for every page the router has shown, with its place in the tab's history. */
export function noteLocation(index: number, pathname: string, search: Record<string, unknown>) {
  trail.set(index, pathname);
  if (pathname !== LIBRARY) return;
  lastUsed = filtersOf(search);
  try {
    sessionStorage.setItem(KEY, JSON.stringify(lastUsed));
  } catch {
    // Not remembered across a reload, then.
  }
}

/** Where the back arrow of the page at `index` leads (of a part of the series `seriesId`). */
export const backFrom = (index: number, seriesId?: string | null): BackTarget =>
  backTarget(trail, index, lastUsed, seriesId);

/** The category and order the library was last shown in: where its tab leads from elsewhere. */
export const lastUsedLibrary = (): LibrarySearch => lastUsed;
