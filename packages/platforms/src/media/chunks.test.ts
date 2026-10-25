import { describe, expect, test } from "bun:test";
import { type PlannedChunk, parseSilences, planChunks, type Silences, type Span } from "./chunks";

const inside = (ms: number, spans: readonly Span[]) =>
  spans.some((s) => s.startMs <= ms && ms < s.endMs);

/** Every millisecond outside a dead span is in exactly one chunk, and no chunk is too long. */
function expectSound(
  chunks: PlannedChunk[],
  durationMs: number,
  silences: Silences,
  maxMs: number,
) {
  for (const chunk of chunks) expect(chunk.endMs - chunk.startMs).toBeLessThanOrEqual(maxMs);
  for (let ms = 0; ms < durationMs; ms += 10) {
    if (inside(ms, silences.dead)) continue;
    expect([ms, chunks.filter((c) => c.startMs <= ms && ms < c.endMs).length]).toEqual([ms, 1]);
  }
}

const none: Silences = { dead: [], silent: [], quiet: [], soft: [] };

describe("planChunks", () => {
  // Dead quiet before, in the middle of and after the talk; shorter pauses that are not.
  const dead = [
    { startMs: 0, endMs: 2_000 },
    { startMs: 31_000, endMs: 36_000 },
    { startMs: 58_000, endMs: 60_000 },
  ];
  const silences: Silences = {
    dead,
    silent: [
      ...dead,
      { startMs: 4_000, endMs: 5_500 },
      { startMs: 14_000, endMs: 14_600 },
      { startMs: 17_000, endMs: 17_400 },
    ].sort((a, b) => a.startMs - b.startMs),
    quiet: [{ startMs: 45_000, endMs: 45_300 }],
    soft: [],
  };

  test("covers all sound, cuts in pauses, and trims dead silence at the edges", () => {
    const chunks = planChunks(60_000, silences, 20_000);
    expectSound(chunks, 60_000, silences, 20_000);
    expect(chunks.at(0)?.startMs).toBe(1_850);
    expect(chunks.at(-1)?.endMs).toBe(58_150);
    // The first cut goes into the longest pause in the chunk's second half, not the longer
    // one early on (which would make a needlessly short chunk).
    expect(chunks.at(0)?.endMs).toBeGreaterThanOrEqual(14_000);
    expect(chunks.at(0)?.endMs).toBeLessThanOrEqual(14_600);
    // A chunk cut inside dead silence ends where the sound did and the next starts where it
    // resumes, each keeping a little margin.
    expect(chunks.map((c) => c.endMs)).toContain(31_150);
    expect(chunks.map((c) => c.startMs)).toContain(35_850);
    // With no real pause in reach, a quiet moment is used instead of a hard cut.
    expect(chunks.some((c) => c.endMs >= 45_000 && c.endMs <= 45_300)).toBe(true);
  });

  test("what is quiet but not dead is a place to cut, never something to leave out", () => {
    // Someone speaks quietly from 20 s to 50 s: by its level, one long "pause".
    const hushed = [{ startMs: 20_000, endMs: 50_000 }];
    const chunks = planChunks(
      60_000,
      { ...none, silent: hushed, quiet: hushed, soft: hushed },
      20_000,
    );
    expectSound(chunks, 60_000, none, 20_000);
    expect(chunks.reduce((sum, c) => sum + c.endMs - c.startMs, 0)).toBe(60_000);
    expect(chunks.reduce((sum, c) => sum + c.speechMs, 0)).toBe(60_000);
    // A whole recording below the level of a pause is sent whole, as one with no sound above it.
    const all = [{ startMs: 0, endMs: 30_000 }];
    expect(planChunks(30_000, { ...none, silent: all }, 280_000)).toEqual([
      { startMs: 0, endMs: 30_000, speechMs: 30_000, soundMs: 0 },
    ]);
  });

  test("a stretch with no pause is cut in a quiet moment, then a soft one, before mid-word", () => {
    // Speech over music: nothing ever drops to a real pause.
    const quiet = [{ startMs: 15_000, endMs: 15_200 }];
    const soft = [
      { startMs: 16_000, endMs: 16_150 },
      { startMs: 33_000, endMs: 33_150 },
    ];
    const ends = (silences: Silences) => planChunks(60_000, silences, 20_000).map((c) => c.endMs);
    // The quiet moment wins over the later soft one; where only a soft one is in reach it is
    // used; with neither, the cut falls at the maximum length.
    expect(ends({ ...none, quiet, soft })).toEqual([15_100, 33_075, 53_075, 60_000]);
    expect(ends({ ...none, soft })).toEqual([16_075, 33_075, 53_075, 60_000]);
    expectSound(planChunks(60_000, { ...none, quiet, soft }, 20_000), 60_000, none, 20_000);
  });

  test("a pause a few seconds in does not end the chunk while a later cut point would do", () => {
    const pause = [{ startMs: 3_000, endMs: 3_400 }];
    const firstEnd = (silences: Silences) => planChunks(60_000, silences, 20_000)[0]?.endMs;
    // The only real pause comes 3 s in; a soft moment sits in the chunk's second half.
    const later = [{ startMs: 15_000, endMs: 15_150 }];
    expect(firstEnd({ ...none, silent: pause, soft: later })).toBe(15_075);
    // With nothing in the second half the chunk does end early: in the pause, not in the soft
    // moment after it.
    const sooner = [{ startMs: 8_000, endMs: 8_150 }];
    expect(firstEnd({ ...none, silent: pause, soft: sooner })).toBe(3_200);
    // A long quiet stretch that reaches into the second half is cut there, not at its middle.
    expect(firstEnd({ ...none, quiet: [{ startMs: 2_000, endMs: 14_000 }] })).toBe(12_000);
  });

  test("continuous sound is cut at the maximum length", () => {
    const chunks = planChunks(50_000, none, 20_000);
    expect(chunks.map((c) => [c.startMs, c.endMs])).toEqual([
      [0, 20_000],
      [20_000, 40_000],
      [40_000, 50_000],
    ]);
  });

  test("dead silence throughout sends nothing", () => {
    const all = [{ startMs: 0, endMs: 30_000 }];
    expect(planChunks(30_000, { ...none, dead: all, silent: all }, 20_000)).toEqual([]);
  });

  test("speech time excludes the dead silence inside a chunk; sound time every pause too", () => {
    const gap = [{ startMs: 4_000, endMs: 5_000 }];
    const pauses = [...gap, { startMs: 7_000, endMs: 7_500 }];
    const [chunk] = planChunks(10_000, { ...none, dead: gap, silent: pauses }, 280_000);
    expect(chunk).toEqual({ startMs: 0, endMs: 10_000, speechMs: 9_000, soundMs: 8_500 });
  });
});

describe("parseSilences", () => {
  test("reads one named detector, clamps to the audio and closes an open silence at the end", () => {
    const log = [
      "[silencedetect@silent @ 0x1] silence_start: -0.02",
      "[silencedetect@quiet @ 0x2] silence_start: 1",
      "[silencedetect@silent @ 0x1] silence_end: 0.5 | silence_duration: 0.52",
      "[silencedetect@quiet @ 0x2] silence_end: 2 | silence_duration: 1",
      "[silencedetect@silent @ 0x1] silence_start: 9.25",
    ].join("\n");
    expect(parseSilences(log, "silent", 10_000)).toEqual([
      { startMs: 0, endMs: 500 },
      { startMs: 9_250, endMs: 10_000 },
    ]);
    expect(parseSilences(log, "quiet", 10_000)).toEqual([{ startMs: 1_000, endMs: 2_000 }]);
  });
});
