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

/** How much the notes for one transcript may hold; the prompt states it and the gates measure it. */
export type NotesPlan = {
  /** End of the last transcript line. */
  durationMs: number;
  /** The transcript's length in `textUnits`. */
  units: number;
  /** Key points, ranked by importance. */
  points: { min: number; max: number };
  /** Chapters in time order, `per` bullets each at most; null when the notes have none. */
  chapters: { min: number; max: number; per: number } | null;
  /** Quotes at most; 0 means no quote section. */
  quotes: number;
  /** Length of the notes at most, in `textUnits` without timestamps (`notesLength`). */
  budget: number;
};

type Tier = Omit<NotesPlan, "durationMs" | "units" | "budget"> & { cap: number };

const MINUTE = 60_000;

/**
 * Tiers by duration (and a floor for nearly empty transcripts). The total cap follows from the
 * structure — a sentence, the points, the chapters, the quotes — so the numbers in the prompt never
 * contradict each other; a model given more room than the structure needs fills it.
 */
function tierOf(durationMs: number, units: number): Tier {
  if (units < 300) return { points: { min: 1, max: 3 }, chapters: null, quotes: 0, cap: 150 };
  if (durationMs <= 10 * MINUTE) {
    return { points: { min: 3, max: 5 }, chapters: null, quotes: 2, cap: 350 };
  }
  if (durationMs <= 30 * MINUTE) {
    return {
      points: { min: 4, max: 6 },
      chapters: { min: 3, max: 4, per: 3 },
      quotes: 2,
      cap: 800,
    };
  }
  if (durationMs <= 90 * MINUTE) {
    const max = Math.min(10, Math.max(4, Math.round(durationMs / MINUTE / 8)));
    const chapters = { min: Math.max(4, max - 2), max, per: 2 };
    return { points: { min: 5, max: 7 }, chapters, quotes: 3, cap: 1300 };
  }
  return {
    points: { min: 5, max: 7 },
    chapters: { min: 10, max: 12, per: 2 },
    quotes: 3,
    cap: 1500,
  };
}

/**
 * Room the tier's structure needs at its smallest — the one-line summary (40), the fewest points
 * (30 each), the fewest chapters (a 16-character title and one 30-character bullet each) — rounded
 * up to tens. A budget below it would ask for more items than the words allow.
 */
function structureFloor({ points, chapters }: Pick<Tier, "points" | "chapters">): number {
  const units = 40 + points.min * 30 + (chapters === null ? 0 : chapters.min * (16 + 30));
  return Math.ceil(units / 10) * 10;
}

/**
 * The plan for a cleaned transcript: the tier for its duration, and a budget of a quarter of the
 * transcript, at least 150 and at most the tier's cap, but never below what the tier's structure
 * needs. Without limits a 5-minute interview (2190 characters) came back as 3600 characters of
 * notes in 68 bullets.
 */
export function notesPlan(clean: readonly SegmentInput[]): NotesPlan {
  const durationMs = clean.at(-1)?.endMs ?? 0;
  const units = clean.reduce((sum, s) => sum + textUnits(s.text), 0);
  const { cap, ...shape } = tierOf(durationMs, units);
  const quarter = Math.min(cap, Math.max(150, Math.round((units * 0.25) / 10) * 10));
  return { durationMs, units, ...shape, budget: Math.max(quarter, structureFloor(shape)) };
}
