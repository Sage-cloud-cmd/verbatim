import type { Paragraph } from "@verbatim/core";

export type TranscriptPageInput = {
  /** Every reading paragraph of the transcript, in any order. */
  paragraphs: readonly Paragraph[];
  fromMs: number;
  toMs?: number | undefined;
  /** Character budget for the rendered page; one paragraph always fits, however long. */
  maxChars: number;
  /** Characters already used before the first paragraph (the page header). */
  usedChars: number;
  render: (paragraph: Paragraph) => string;
};

export type TranscriptPageResult = { paragraphs: Paragraph[]; nextFromMs: number | null };

/**
 * One page of reading paragraphs, resumable by start time.
 *
 * The page opens at the paragraph containing `fromMs` (the first of those sharing the latest start
 * at or before it) and stops before the paragraph that would overflow `maxChars`. It only stops
 * where the start time strictly increases, so `nextFromMs` always lands on exactly the first
 * paragraph left out: calling again from it neither repeats nor skips anything, and it is always
 * later than `fromMs`, so paging a whole transcript always ends.
 */
export function transcriptPage(input: TranscriptPageInput): TranscriptPageResult {
  const { fromMs, toMs, maxChars, render } = input;
  const ordered = [...input.paragraphs]
    .filter(
      (paragraph) =>
        paragraph.endMs > fromMs ||
        (paragraph.endMs === paragraph.startMs && paragraph.startMs >= fromMs),
    )
    .filter((paragraph) => toMs === undefined || paragraph.startMs < toMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (ordered.length === 0) return { paragraphs: [], nextFromMs: null };

  let first = 0;
  for (let index = 0; index < ordered.length; index++) {
    const paragraph = ordered[index] as Paragraph;
    if (paragraph.startMs > fromMs) break;
    if (index === 0 || paragraph.startMs !== (ordered[index - 1] as Paragraph).startMs)
      first = index;
  }

  const page: Paragraph[] = [];
  let used = input.usedChars;
  for (let index = first; index < ordered.length; index++) {
    const paragraph = ordered[index] as Paragraph;
    const length = render(paragraph).length + 2;
    const previous = page.at(-1);
    if (previous && used + length > maxChars && paragraph.startMs > previous.startMs) {
      return { paragraphs: page, nextFromMs: paragraph.startMs };
    }
    page.push(paragraph);
    used += length;
  }
  return { paragraphs: page, nextFromMs: null };
}
