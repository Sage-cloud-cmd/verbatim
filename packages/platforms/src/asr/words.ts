import { invalidResponse } from "../failures";
import type { Word } from "./sentences";

/**
 * The last words of a chunk may end a little past it (MP3 padding). Up to this much is clamped to
 * the chunk end; more is a broken response. The same slack 百炼's words get.
 */
const END_SLACK_MS = 500;
/**
 * How far a word may start before the one ahead of it ends and still be taken as the next word:
 * it is moved to start where that one ends. Further back is out of order, and the whole answer is
 * refused. The same slack 百炼's words get.
 */
const OVERLAP_SLACK_MS = 500;

/** A word as a recognizer timed it: milliseconds from the start of its chunk. */
export type ChunkWord = { startMs: number; endMs: number; text: string; punctuation: string };

/**
 * A chunk's words moved to absolute time, held to the rules every word-timed transcript keeps:
 * times never go backwards (a word starting up to `OVERLAP_SLACK_MS` before the one ahead ends is
 * moved up to that end, further back is a broken response), nothing ends more than `END_SLACK_MS`
 * past the chunk, and what ends past it within that is clamped to it.
 */
export function placeWords(
  words: readonly ChunkWord[],
  chunk: { startMs: number; endMs: number },
): Word[] {
  const durationMs = chunk.endMs - chunk.startMs;
  const placed: Word[] = [];
  let previous = 0;
  for (const { startMs: begin, endMs: end, text, punctuation } of words) {
    if (!Number.isFinite(begin) || !Number.isFinite(end)) throw invalidResponse("词时间不是数字");
    if (begin < previous - OVERLAP_SLACK_MS) throw invalidResponse("词开始早于上一个词结束");
    if (end < begin) throw invalidResponse("词结束早于开始");
    if (end > durationMs + END_SLACK_MS) throw invalidResponse("词结束超出本段");
    const from = Math.max(begin, previous);
    const to = Math.max(end, from);
    placed.push({
      startMs: chunk.startMs + Math.round(Math.min(from, durationMs)),
      endMs: chunk.startMs + Math.round(Math.min(to, durationMs)),
      text,
      punctuation,
    });
    previous = to;
  }
  return placed;
}
