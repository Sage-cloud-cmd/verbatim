import type { SegmentInput } from "@verbatim/contract";

/** Han, kana and hangul: each character is one unit. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** A word of letters or digits in any other script (`don't` is one word). */
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;

/**
 * Length in Chinese-character equivalents: a Han, kana or hangul character counts 1, a word of
 * letters or digits counts 1.5, punctuation and spaces nothing. Counting letters instead would
 * make an English transcript look several times longer than a Chinese one of the same duration.
 */
export function textUnits(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const words = text.replace(CJK, " ").match(WORD)?.length ?? 0;
  return cjk + words * 1.5;
}

export type Range = { min: number; max: number };

/** How the notes for one transcript are laid out; the prompt states it and the gates measure it. */
export type NotesPlan = {
  /** End of the last transcript line. */
  durationMs: number;
  /** The transcript's length in `textUnits`. */
  units: number;
  /** `##` sections with a start time, between 概览 and the optional 结论. */
  sections: Range;
  /** Target length in `textUnits` without timestamps (`notesLength`). */
  length: Range;
};

const MINUTE = 60_000;

/**
 * Sections by duration, each boundary in the shorter tier; a nearly empty transcript gets one or
 * two whatever its duration, since there is nothing to divide. Up to 10 minutes, at most five: the
 * first real run on the 5:35 interview made seven, splitting one event (撤班, then the freedom it
 * bought) across two sections.
 */
function sectionsOf(durationMs: number, units: number): Range {
  if (units < 300) return { min: 1, max: 2 };
  if (durationMs <= 3 * MINUTE) return { min: 2, max: 4 };
  if (durationMs <= 10 * MINUTE) return { min: 3, max: 5 };
  if (durationMs <= 30 * MINUTE) return { min: 4, max: 8 };
  if (durationMs <= 90 * MINUTE) return { min: 6, max: 12 };
  return { min: 8, max: 15 };
}

const fifties = (units: number) => Math.round(units / 50) * 50;

/**
 * A quarter either side of 18·√units + 150, in fifties, centred at most on 1.3× the transcript.
 * Sublinear, because a dense 2-minute tutorial needs about as many words as it has (the
 * hand-written Git sample is 521 units for a 558-unit transcript) while an hour needs a few
 * thousand, not a third of everything; capped, so a 30-second clip is not padded out. On one 5:35
 * interview, 3614 characters with no limit (09-30) read as 啰嗦, and a 350-character limit (10-01)
 * gave telegrams with the story gone; the user-approved hand-written samples sit in the middle of
 * this range (914 units within 700~1200 for that interview, 521 within 450~700 for the tutorial).
 */
function lengthOf(units: number): Range {
  const mid = Math.min(18 * Math.sqrt(units) + 150, 1.3 * units);
  return { min: Math.max(50, fifties(0.75 * mid)), max: Math.max(100, fifties(1.25 * mid)) };
}

/** The plan for a cleaned transcript: sections for its duration, a length for its words. */
export function notesPlan(clean: readonly SegmentInput[]): NotesPlan {
  const durationMs = clean.at(-1)?.endMs ?? 0;
  const units = clean.reduce((sum, s) => sum + textUnits(s.text), 0);
  return { durationMs, units, sections: sectionsOf(durationMs, units), length: lengthOf(units) };
}
