import { describe, expect, test } from "bun:test";
import type { NotesState, TranscriptState } from "@verbatim/contract";
import {
  BUSY_MS,
  type Clock,
  createRefresher,
  DRAFT_MS,
  IDLE_MS,
  MIN_GAP_MS,
  nextRefreshDelay,
  notesDue,
  transcriptDue,
} from "./refresh";

const ready: TranscriptState = { state: "ready" };
const failedJob = { code: "llm_auth_failed" as const, detail: null };

describe("refresh policy", () => {
  test("finished and failed videos keep refreshing while the page is visible", () => {
    // The reported bug: notes failed, were fixed on the website, and the panel never noticed.
    const settled: { transcript: TranscriptState; notes: NotesState }[] = [
      { transcript: ready, notes: { state: "failed", error: failedJob } },
      { transcript: ready, notes: { state: "ready", edited: false, stale: false } },
      { transcript: ready, notes: { state: "none" } },
      { transcript: ready, notes: { state: "unconfigured" } },
      { transcript: { state: "failed", error: failedJob }, notes: { state: "waiting" } },
    ];
    for (const video of settled) expect(nextRefreshDelay(video, true)).toBe(IDLE_MS);
    // Not imported or not connected: the page is still looked up now and then.
    expect(nextRefreshDelay(null, true)).toBe(IDLE_MS);
  });

  test("a hidden page sets no timer at all", () => {
    expect(nextRefreshDelay(null, false)).toBeNull();
    expect(
      nextRefreshDelay({ transcript: ready, notes: { state: "generating", progress: 40 } }, false),
    ).toBeNull();
    expect(
      nextRefreshDelay(
        { transcript: { state: "transcribing", progress: 3 }, notes: { state: "waiting" } },
        false,
      ),
    ).toBeNull();
  });

  test("notes being written refresh fast enough to watch the draft; running jobs a little slower", () => {
    expect(
      nextRefreshDelay({ transcript: ready, notes: { state: "generating", progress: 40 } }, true),
    ).toBe(DRAFT_MS);
    expect(DRAFT_MS).toBeLessThanOrEqual(2_000);
    expect(nextRefreshDelay({ transcript: ready, notes: { state: "queued" } }, true)).toBe(BUSY_MS);
    expect(
      nextRefreshDelay(
        { transcript: { state: "queued", position: 2 }, notes: { state: "waiting" } },
        true,
      ),
    ).toBe(BUSY_MS);
  });

  test("the transcript is read again whenever its revision is not the one on screen", () => {
    const info = (revision: number) => ({
      origin: "asr" as const,
      engine: null,
      segmentCount: 3,
      revision,
    });
    expect(transcriptDue({ transcript: ready, transcriptInfo: info(1) }, null)).toBe(true);
    expect(transcriptDue({ transcript: ready, transcriptInfo: info(1) }, 1)).toBe(false);
    // Transcribed again on the website (speakers added): a new revision replaces the old text.
    expect(transcriptDue({ transcript: ready, transcriptInfo: info(2) }, 1)).toBe(true);
    // While transcribing again, the previous transcript stays readable.
    expect(
      transcriptDue({ transcript: { state: "fetching" }, transcriptInfo: info(1) }, null),
    ).toBe(true);
    expect(transcriptDue({ transcript: { state: "fetching" }, transcriptInfo: null }, null)).toBe(
      false,
    );
  });

  test("ready notes are read on every refresh; old notes under a new run only once", () => {
    // An edit on the website changes the text, not the state.
    expect(notesDue({ state: "ready", edited: false, stale: false }, true)).toBe(true);
    for (const state of [
      { state: "queued" },
      { state: "generating", progress: 10 },
      { state: "failed", error: failedJob },
    ] satisfies NotesState[]) {
      expect(notesDue(state, false)).toBe(true);
      expect(notesDue(state, true)).toBe(false);
    }
    expect(notesDue({ state: "none" }, false)).toBe(false);
  });
});

/** Timers that only run when the test says so. */
function manualClock() {
  let time = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  const clock: Clock = {
    now: () => time,
    setTimeout: (run, ms) => {
      timers.set(next, { at: time + ms, run });
      return next++;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };
  const advance = async (ms: number) => {
    time += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= time) {
        timers.delete(id);
        timer.run();
      }
    }
    await Promise.resolve();
    await Promise.resolve();
  };
  return { clock, advance };
}

describe("refresher", () => {
  test("coming back within the minimum gap still refreshes, just a moment later", async () => {
    const { clock, advance } = manualClock();
    let runs = 0;
    // Hidden page: the refresh sets no further timer.
    const refresher = createRefresher(async () => {
      runs++;
      return null;
    }, clock);
    await refresher.now();
    expect(runs).toBe(1);
    await advance(500);
    refresher.soon();
    await advance(0);
    expect(runs).toBe(1);
    await advance(MIN_GAP_MS);
    expect(runs).toBe(2);
  });

  test("a refresh asked for while one runs happens once more afterwards", async () => {
    const { clock } = manualClock();
    let runs = 0;
    let release: () => void = () => undefined;
    const refresher = createRefresher(async () => {
      runs++;
      if (runs === 1) await new Promise<void>((resolve) => (release = resolve));
      return null;
    }, clock);
    const first = refresher.now();
    void refresher.now();
    release();
    await first;
    await Promise.resolve();
    expect(runs).toBe(2);
  });
});
