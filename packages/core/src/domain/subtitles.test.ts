import { expect, test } from "bun:test";
import { normalizeSegments } from "./subtitles";

test("captions are sorted, blank lines dropped, bad ends repaired from the next start or +4 s", () => {
  const out = normalizeSegments([
    { startMs: 5_000, endMs: 5_000, text: "second" },
    { startMs: 1_000, endMs: 2_000, text: "  first \n line " },
    { startMs: 3_000, endMs: 3_500, text: "   " },
    { startMs: 9_000, endMs: 8_000, text: "last" },
  ]);
  expect(out).toEqual([
    { startMs: 1_000, endMs: 2_000, text: "first line" },
    { startMs: 5_000, endMs: 9_000, text: "second" },
    { startMs: 9_000, endMs: 13_000, text: "last" },
  ]);
});
