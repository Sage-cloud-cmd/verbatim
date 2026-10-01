import { describe, expect, test } from "bun:test";
import type { Word } from "./sentences";
import { assignSpeakers, type Turn } from "./speakers";

const word = (startMs: number, endMs: number): Word => ({
  startMs,
  endMs,
  text: "字",
  punctuation: "",
});
const turn = (startMs: number, endMs: number, speaker: number): Turn => ({
  startMs,
  endMs,
  speaker,
});
const speakers = (words: readonly Word[]) => words.map((w) => w.speaker);
const anySpeaker = (words: readonly Word[]) => words.some((w) => "speaker" in w);

describe("assignSpeakers", () => {
  test("each word takes the turn it overlaps most; speakers are renumbered by first appearance", () => {
    const words = [word(0, 1_000), word(1_800, 2_600), word(3_000, 4_000)];
    // The second word overlaps speaker 7 by 200 ms and speaker 3 by 600 ms.
    const turns = [turn(2_000, 5_000, 3), turn(0, 2_000, 7)];
    expect(speakers(assignSpeakers(words, turns))).toEqual([0, 1, 1]);
  });

  test("no overlap: the nearest turn within 1 s, else the speaker before (or the first one after)", () => {
    const words = [
      word(0, 500), // 1.1 s before the first turn: takes the first speaker found after it
      word(2_000, 2_400), // inside speaker 4's turn
      word(3_300, 3_400), // 0.8 s after speaker 4, 0.9 s before speaker 9
      word(3_500, 3_600), // 1.0 s after speaker 4, 0.7 s before speaker 9
      word(7_500, 7_600), // 1.5 s and 1.3 s from the turns around it: keeps speaker 9
      word(9_000, 9_000), // zero length, inside speaker 4's second turn
    ];
    const turns = [turn(1_600, 2_500, 4), turn(4_300, 6_000, 9), turn(8_900, 9_500, 4)];
    expect(speakers(assignSpeakers(words, turns))).toEqual([0, 0, 0, 1, 1, 0]);
  });

  test("a long turn still counts after shorter turns that start inside it", () => {
    const words = [word(9_000, 9_500), word(11_000, 11_500)];
    const turns = [turn(0, 10_000, 1), turn(500, 800, 2), turn(11_000, 12_000, 3)];
    expect(speakers(assignSpeakers(words, turns))).toEqual([0, 1]);
  });

  test("one speaker, or no turns: no word gets a speaker", () => {
    const words = [word(0, 1_000), word(1_000, 2_000)];
    expect(anySpeaker(assignSpeakers(words, [turn(0, 2_000, 5)]))).toBe(false);
    expect(anySpeaker(assignSpeakers(words, []))).toBe(false);
  });

  test("more voices than speaker numbers (0–99) is a broken result: no word gets a speaker", () => {
    const words = Array.from({ length: 101 }, (_, n) => word(n * 10, n * 10 + 10));
    const turns = words.map((w, n) => turn(w.startMs, w.endMs, n));
    expect(anySpeaker(assignSpeakers(words, turns))).toBe(false);
    expect(assignSpeakers(words.slice(0, 100), turns).at(-1)?.speaker).toBe(99);
  });
});
