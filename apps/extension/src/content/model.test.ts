import { expect, test } from "bun:test";
import type { NotesState, TranscriptState } from "@verbatim/contract";
import { clampPosition, defaultTab } from "./model";

const info = { origin: "asr" as const, engine: null, segmentCount: 10, revision: 1 };
const ready: TranscriptState = { state: "ready" };
const video = (
  transcript: TranscriptState,
  notes: NotesState,
  transcriptInfo: typeof info | null = transcript.state === "ready" ? info : null,
) => ({ transcript, notes, transcriptInfo });

test("the panel opens on the notes when there are notes to read or being written", () => {
  expect(defaultTab(video(ready, { state: "ready", edited: false, stale: false }), true)).toBe(
    "notes",
  );
  expect(defaultTab(video(ready, { state: "generating", progress: 30 }), false)).toBe("notes");
  // Regenerating keeps the previous notes readable; a first run has nothing to read yet.
  expect(defaultTab(video(ready, { state: "queued" }), true)).toBe("notes");
  expect(defaultTab(video(ready, { state: "queued" }), false)).toBe("transcript");
});

test("otherwise on the transcript once there is one, or its failure to act on", () => {
  const failed = { state: "failed" as const, error: { code: "llm_failed" as const, detail: null } };
  expect(defaultTab(video(ready, failed), true)).toBe("transcript");
  expect(defaultTab(video(ready, { state: "unconfigured" }), false)).toBe("transcript");
  expect(
    defaultTab(
      video({ state: "failed", error: { code: "asr_failed", detail: null } }, { state: "waiting" }),
      false,
    ),
  ).toBe("transcript");
  // Transcribed again: the previous transcript is still there to read.
  expect(defaultTab(video({ state: "fetching" }, { state: "waiting" }, info), false)).toBe(
    "transcript",
  );
  // Nothing to read yet: the transcript is what arrives first, and the tab no longer moves by
  // itself once it does.
  expect(defaultTab(video({ state: "queued", position: 1 }, { state: "waiting" }), false)).toBe(
    "transcript",
  );
});

test("a stored position from a bigger screen is pulled back into view", () => {
  const viewport = { width: 1280, height: 720 };
  expect(clampPosition({ right: 3000, top: 2000 }, viewport, 380)).toEqual({
    right: 892,
    top: 560,
  });
  expect(clampPosition({ right: -40, top: -10 }, viewport, 380)).toEqual({ right: 8, top: 8 });
  expect(clampPosition({ right: 16, top: 72 }, viewport, 380)).toEqual({ right: 16, top: 72 });
});
