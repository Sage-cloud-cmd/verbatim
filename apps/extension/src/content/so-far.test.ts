import { expect, test } from "bun:test";
import type { Segment, TextSoFar } from "@verbatim/contract";
import { foldTextSoFar, type TextSoFarHeld } from "./so-far";

// The same cases as the website's (`apps/web/src/features/detail/view.test.ts`): the two must
// treat the server's answers alike.

/** Sentences `from`…`to` (exclusive) of a talk, four seconds each. */
const said = (from: number, to: number, word = "第"): Segment[] =>
  Array.from({ length: to - from }, (_, i) => ({
    index: from + i,
    startMs: (from + i) * 4_000,
    endMs: (from + i + 1) * 4_000,
    text: `${word} ${from + i + 1} 句。`,
  }));

/** An answer as the server gives it; positions are the server's own and say nothing here. */
const answer = (segments: Segment[], rest: Partial<TextSoFar> = {}): TextSoFar => ({
  segments,
  next: 9_000_000 + (segments.at(-1)?.index ?? -1) + 1,
  fromStart: false,
  coveredMs: segments.at(-1)?.endMs ?? 0,
  durationMs: 36 * 60_000,
  transcriptRevision: null,
  ...rest,
});

const gone = { segments: [], next: 0, fromStart: true, coveredMs: 0 };
const texts = (held: TextSoFarHeld) => held.segments.map((s) => s.text);

test("answers are added at the end of what is held, and what is held is left as it is", () => {
  const first = foldTextSoFar(null, answer(said(0, 3), { fromStart: true }));
  expect(first).toEqual({
    segments: said(0, 3),
    next: 9_000_003,
    coveredMs: 12_000,
    durationMs: 36 * 60_000,
    transcriptRevision: null,
  });
  // Nothing new: the very same thing is held, so nothing on screen is drawn again.
  expect(foldTextSoFar(first, answer([], { next: first.next, coveredMs: 12_000 }))).toBe(first);
  const more = foldTextSoFar(first, answer(said(3, 5)));
  expect(texts(more)).toEqual(texts({ ...first, segments: said(0, 5) }));
  expect(more).toMatchObject({ next: 9_000_005, coveredMs: 20_000 });
});

test("another text replaces what is held; one that was given up leaves nothing", () => {
  const held = foldTextSoFar(null, answer(said(0, 4), { fromStart: true }));
  // The backup recognizer has started over and already has two sentences of its own.
  const again = foldTextSoFar(held, answer(said(0, 2, "备用"), { fromStart: true }));
  expect(texts(again)).toEqual(["备用 1 句。", "备用 2 句。"]);
  // It has started over and has nothing yet, or the transcription failed: nothing is held.
  expect(foldTextSoFar(held, answer([], gone))).toMatchObject({ segments: [], next: 0 });
});

test("when the transcript is stored, what is held stays to be swapped for it", () => {
  const held = foldTextSoFar(null, answer(said(0, 4), { fromStart: true }));
  const stored = foldTextSoFar(held, answer([], { ...gone, transcriptRevision: 1 }));
  expect(stored).toEqual({ ...held, transcriptRevision: 1 });
  expect(foldTextSoFar(stored, answer([], { ...gone, transcriptRevision: 1 }))).toBe(stored);
});

test("an answer that does not carry on from what is held is never patched in", () => {
  const held = foldTextSoFar(null, answer(said(0, 3), { fromStart: true }));
  const nothing = { segments: [], next: 0, coveredMs: 0 };
  // A sentence missing, one twice, a "start" that is not one, a stand that is not ours: what is
  // held goes, and the next request (`after` 0) reads the text from its beginning.
  expect(foldTextSoFar(held, answer(said(4, 6)))).toMatchObject(nothing);
  expect(foldTextSoFar(held, answer(said(2, 5)))).toMatchObject(nothing);
  expect(foldTextSoFar(held, answer(said(1, 4), { fromStart: true }))).toMatchObject(nothing);
  expect(foldTextSoFar(held, answer([], { next: 9_000_009 }))).toMatchObject(nothing);
  expect(foldTextSoFar(null, answer(said(3, 5)))).toMatchObject(nothing);
});
