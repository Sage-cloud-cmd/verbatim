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

/** How much the notes for one transcript may hold; the prompt states it and the gates measure it. */
export type NotesPlan = {
  /** End of the last transcript line. */
  durationMs: number;
  /** The transcript's length in `textUnits`. */
  units: number;
  /** Key points, in the order the video makes them. */
  points: Range;
  /** Stages of 「经过」/「章节」 in time order, with `bullets` under each; null when there are none. */
  stages: (Range & { bullets: Range }) | null;
  /** Length of the notes at most, in `textUnits` without timestamps (`notesLength`). */
  budget: number;
};

type Shape = Pick<NotesPlan, "points" | "stages">;

const MINUTE = 60_000;

/** Tiers by duration, and one for nearly empty transcripts whatever their duration. */
function shapeOf(durationMs: number, units: number): Shape {
  if (units < 300) return { points: { min: 1, max: 3 }, stages: null };
  if (durationMs <= 10 * MINUTE) {
    return { points: { min: 3, max: 5 }, stages: { min: 2, max: 4, bullets: { min: 2, max: 3 } } };
  }
  if (durationMs <= 30 * MINUTE) {
    return { points: { min: 4, max: 6 }, stages: { min: 3, max: 6, bullets: { min: 2, max: 4 } } };
  }
  if (durationMs <= 90 * MINUTE) {
    const max = Math.min(10, Math.max(4, Math.round(durationMs / MINUTE / 8)));
    const stages = { min: Math.max(4, max - 2), max, bullets: { min: 2, max: 4 } };
    return { points: { min: 5, max: 7 }, stages };
  }
  return { points: { min: 5, max: 8 }, stages: { min: 10, max: 14, bullets: { min: 2, max: 3 } } };
}

/**
 * What the structure holds at its smallest or largest: a 60-character summary, 50 per point, and
 * per stage a 14-character title and 35 per bullet.
 */
function structure({ points, stages }: Shape, end: keyof Range): number {
  const perStage = stages === null ? 0 : 14 + stages.bullets[end] * 35;
  return 60 + points[end] * 50 + (stages === null ? 0 : stages[end] * perStage);
}

const tens = (units: number) => Math.round(units / 10) * 10;

/**
 * The plan for a cleaned transcript: the shape for its duration, and a budget of 30 % of the
 * transcript held between what the shape needs at its smallest (rounded up, so the prompt never
 * asks for more items than the words allow) and at its largest (more room only gets filled).
 * Without any limit a 5-minute interview came back as 3600 characters in 68 bullets; with a
 * 350-character limit it came back as telegrams with the story gone.
 */
export function notesPlan(clean: readonly SegmentInput[]): NotesPlan {
  const durationMs = clean.at(-1)?.endMs ?? 0;
  const units = clean.reduce((sum, s) => sum + textUnits(s.text), 0);
  const shape = shapeOf(durationMs, units);
  const floor = Math.ceil(structure(shape, "min") / 10) * 10;
  const budget = Math.min(tens(structure(shape, "max")), Math.max(floor, tens(units * 0.3)));
  return { durationMs, units, ...shape, budget };
}
