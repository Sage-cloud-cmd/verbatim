import { type TimeMark as CoreTimeMark, findTimeMarks as findCoreTimeMarks } from "@verbatim/core";

/** `[03:05]` or `[1:02:03]` as written in notes. */
export const bracketedTimestamp = /\[((?:\d{1,2}:)?\d{1,2}:\d{2})\]/g;

/** "03:05" → 185000, "1:02:03" → 3723000; null for anything else. */
export function parseTimestamp(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d{1,2}$/.test(p))) return null;
  const [a = 0, b = 0, c] = parts.map(Number);
  const seconds = c === undefined ? a * 60 + b : a * 3600 + b * 60 + c;
  return seconds * 1000;
}

/** A time mark in the notes, as the page shows it. The syntax itself lives in `@verbatim/core`. */
export type TimeMark = CoreTimeMark & {
  /** `03:05`, or a range with its separator evened out: `00:09 ~ 00:34`. */
  label: string;
};

/** Every time mark in a text — single stamps `[03:05]` and ranges `[00:09 ~ 00:34]` — in order. */
export function findTimeMarks(text: string): TimeMark[] {
  return findCoreTimeMarks(text).map((mark) => ({
    ...mark,
    label: mark.end === null ? mark.start : `${mark.start} ~ ${mark.end}`,
  }));
}

/** Text that is one time mark and nothing else, brackets optional: a link's text, say. */
export function wholeTimeMark(text: string): TimeMark | null {
  const bracketed = `[${text.trim().replace(/^\[|\]$/g, "")}]`;
  const [mark] = findTimeMarks(bracketed);
  return mark?.length === bracketed.length ? mark : null;
}
