import type { Word } from "./sentences";

/** A stretch of audio one voice holds, as diarization reports it. `speaker` is the provider's id. */
export type Turn = { startMs: number; endMs: number; speaker: number };

/** A word that touches no turn still takes the nearest one within this distance. */
const NEAREST_MS = 1_000;

/**
 * More distinct voices than the contract's `Speaker` numbers (0–99) is a broken result, not a
 * crowd: such a transcript is kept without speakers rather than failing validation on save.
 */
export const MAX_SPEAKERS = 100;

function bare({ startMs, endMs, text, punctuation }: Word): Word {
  return { startMs, endMs, text, punctuation };
}

/**
 * The provider speaker of the turn `word` overlaps most; failing that, of the nearest turn within
 * `NEAREST_MS` (a zero-length word inside a turn counts as nearest to it). `turns` are sorted by
 * start and `reach[i]` is the latest end among `turns[0..i]`, so turns that end too early to
 * matter are skipped by binary search even when turns overlap.
 */
function speakerOf(word: Word, turns: readonly Turn[], reach: readonly number[]): number | null {
  let lo = 0;
  let hi = turns.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((reach[mid] ?? 0) < word.startMs - NEAREST_MS) lo = mid + 1;
    else hi = mid;
  }
  let best: Turn | null = null;
  let bestOverlap = 0;
  let nearest: Turn | null = null;
  let nearestGap = Number.POSITIVE_INFINITY;
  for (let i = lo; i < turns.length; i++) {
    const turn = turns[i] as Turn;
    if (turn.startMs > word.endMs + NEAREST_MS) break;
    const overlap = Math.min(word.endMs, turn.endMs) - Math.max(word.startMs, turn.startMs);
    if (overlap > bestOverlap) {
      best = turn;
      bestOverlap = overlap;
    }
    const gap = Math.max(turn.startMs - word.endMs, word.startMs - turn.endMs);
    if (gap < nearestGap) {
      nearest = turn;
      nearestGap = gap;
    }
  }
  if (best !== null) return best.speaker;
  return nearest !== null && nearestGap <= NEAREST_MS ? nearest.speaker : null;
}

/**
 * Gives each word the speaker of the diarization turn it overlaps most, else of the nearest turn
 * within `NEAREST_MS`, else the speaker of the word before it (at the very start, of the first
 * word that has one). Speakers are then renumbered 0, 1, … by first appearance. Fewer than two
 * speakers says nothing worth showing: the words then come back with no speaker at all.
 */
export function assignSpeakers(words: readonly Word[], turns: readonly Turn[]): Word[] {
  const sorted = [...turns].sort((a, b) => a.startMs - b.startMs);
  const reach: number[] = [];
  for (const turn of sorted) {
    reach.push(Math.max(reach.at(-1) ?? Number.NEGATIVE_INFINITY, turn.endMs));
  }
  const found = words.map((word) => speakerOf(word, sorted, reach));
  const firstFound = found.find((speaker) => speaker !== null) ?? null;
  let carried = firstFound;
  const raw = found.map((speaker) => {
    carried = speaker ?? carried;
    return carried;
  });
  const numbers = new Map<number, number>();
  for (const speaker of raw) {
    if (speaker !== null && !numbers.has(speaker)) numbers.set(speaker, numbers.size);
  }
  if (numbers.size < 2 || numbers.size > MAX_SPEAKERS) return words.map(bare);
  return words.map((word, index) => {
    const speaker = numbers.get(raw[index] ?? -1);
    return speaker === undefined ? bare(word) : { ...bare(word), speaker };
  });
}
