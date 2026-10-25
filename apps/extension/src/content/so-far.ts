import type { Segment, TextSoFar } from "@verbatim/contract";

// What the panel holds of the text a running transcription has recognised so far (`TextSoFar` in
// the contract, answer after answer), to read while the rest is still out. The same rules as the
// website's (`apps/web/src/features/detail/view.ts`), which this cannot import: kept in step by
// hand until they move to core.

/** The text so far as the panel holds it. */
export type TextSoFarHeld = {
  /** From the start of the video, in order, without a gap. */
  segments: Segment[];
  /** Where the panel stands in it: sent as `after` with the next request. */
  next: number;
  coveredMs: number;
  durationMs: number | null;
  /**
   * Set once the transcript itself is stored. The text held stays on screen until that
   * transcript has been read, and then gives way to it in one step.
   */
  transcriptRevision: number | null;
};

const NO_TEXT = { segments: [], next: 0, coveredMs: 0 };

/**
 * Adds one answer to what the panel holds. What is on screen is only ever continued at its end or
 * replaced as a whole, never patched:
 *   - more sentences that carry on from the last one held are added behind it;
 *   - sentences marked `fromStart` are another text (the first answer, or the backup recognizer
 *     starting over): they replace what was held;
 *   - no sentences and a transcript to read instead: what is held stays for the swap;
 *   - no sentences and no transcript, said `fromStart`: the attempt was given up, or has not got
 *     anywhere yet. Nothing is held.
 * An answer that does not fit what is held (it should not happen) empties it, and the next
 * request starts from the beginning.
 */
export function foldTextSoFar(held: TextSoFarHeld | null, answer: TextSoFar): TextSoFarHeld {
  const { durationMs, transcriptRevision } = answer;
  const first = answer.segments[0];
  if (first === undefined) {
    if (transcriptRevision !== null && held && held.segments.length > 0) {
      return held.transcriptRevision === transcriptRevision
        ? held
        : { ...held, transcriptRevision };
    }
    if (!answer.fromStart && held && held.next === answer.next) return held;
    return { ...NO_TEXT, durationMs, transcriptRevision };
  }
  const continues = !answer.fromStart && held !== null;
  if (first.index !== (continues ? held.segments.length : 0)) {
    return { ...NO_TEXT, durationMs, transcriptRevision };
  }
  return {
    segments: continues ? [...held.segments, ...answer.segments] : answer.segments,
    next: answer.next,
    coveredMs: answer.coveredMs,
    durationMs,
    transcriptRevision,
  };
}
