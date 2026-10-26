import type { SeriesInput } from "@verbatim/contract";

// The course a lesson is handed over from (契约 `SeriesInput`), for the library to keep a course's
// lessons together and in order. Only the course panel knows a lesson's place in its course, so
// only its imports carry one. `url` is left out here: the background sets it from the tab.
//
// The content script does not load the contract's schemas (they would weigh down every page), so
// the key and title rules are repeated here; a test holds them to the contract's.

/** The contract's `SeriesInput.key`. */
export const SERIES_KEY = /^(?:xiaoe|xuecheng):[0-9A-Za-z_.-]{1,80}:[0-9A-Za-z_.-]{1,80}$/;
/** The contract's `Title` ceiling, in UTF-16 units. */
const TITLE_MAX = 200;

/** A course as the import names it: `<site>:<shop or book>:<course>`, and its name. */
export type SeriesCourse = { key: string; title: string };

/**
 * The course `site` / `owner` / `course` names, as the contract accepts it; null when an id or
 * the name does not fit (the lessons then go without one rather than under a made-up course).
 */
export function seriesCourse(
  site: "xiaoe" | "xuecheng",
  owner: string,
  course: string,
  name: string,
): SeriesCourse | null {
  const key = `${site}:${owner}:${course}`;
  let title = name.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
  // A cut never splits a character in two.
  if (/[\uD800-\uDBFF]$/.test(title)) title = title.slice(0, -1);
  title = title.trim();
  return SERIES_KEY.test(key) && title !== "" ? { key, title } : null;
}

/**
 * Each lesson's place in its course: 1-based, in the order given (the catalogue's), out of all of
 * them. Lessons the panel does not list (图文, 音频…) take no place.
 */
export function placeInSeries<L extends { series?: SeriesInput }>(
  lessons: readonly L[],
  course: SeriesCourse | null,
): L[] {
  if (course === null) return [...lessons];
  const total = lessons.length;
  return lessons.map((lesson, i) => ({ ...lesson, series: { ...course, index: i + 1, total } }));
}
