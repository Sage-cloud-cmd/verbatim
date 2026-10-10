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
  retryDelay,
  transcriptDue,
  transcriptRevision,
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
    expect(transcriptDue({ transcriptInfo: info(1) }, null)).toBe(true);
    expect(transcriptDue({ transcriptInfo: info(1) }, 1)).toBe(false);
    // Transcribed again on the website (speakers added): a new revision replaces the old text.
    expect(transcriptDue({ transcriptInfo: info(2) }, 1)).toBe(true);
    // No transcript yet: nothing to read.
    expect(transcriptDue({ transcriptInfo: null }, null)).toBe(false);
    expect(transcriptDue({ transcriptInfo: null, transcriptRevision: null }, null)).toBe(false);
  });

  test("the lookup's summary is enough to start reading: no need to wait for the full record", () => {
    // Opening the panel: only the launcher's lookup is known, and it names the revision.
    expect(transcriptRevision({ transcriptInfo: null, transcriptRevision: 4 })).toBe(4);
    expect(transcriptDue({ transcriptInfo: null, transcriptRevision: 4 }, null)).toBe(true);
    // A summary newer than the record on hand (the answer to 「重新转录」) wins: revisions only go up.
    const info = { origin: "asr" as const, engine: null, segmentCount: 3, revision: 4 };
    expect(transcriptRevision({ transcriptInfo: info, transcriptRevision: 5 })).toBe(5);
    expect(transcriptRevision({ transcriptInfo: info, transcriptRevision: 3 })).toBe(4);
  });

  test("after a request without an answer: again at the busy rhythm, then less and less often", () => {
    // The reported wait: one stalled poll, and nothing for the next 30 seconds.
    expect(retryDelay(1)).toBe(BUSY_MS);
    expect(retryDelay(2)).toBe(BUSY_MS);
    const later = [3, 4, 5, 6, 20].map(retryDelay);
    expect(later).toEqual([...later].sort((a, b) => a - b));
    expect(later[0]).toBeGreaterThan(BUSY_MS);
    expect(later.at(-1)).toBe(IDLE_MS);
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

  test("a restart does not queue behind the run under way, whose answer no longer counts", async () => {
    // The page moved to another video while the old one was still being read.
    const { clock, advance } = manualClock();
    const releases: ((delay: number | null) => void)[] = [];
    const refresher = createRefresher(
      () => new Promise<number | null>((resolve) => releases.push(resolve)),
      clock,
    );
    void refresher.now();
    expect(releases).toHaveLength(1);
    refresher.restart();
    expect(releases).toHaveLength(2);
    // The abandoned run asks for another run right away; the current one for none.
    releases[0]?.(0);
    await advance(0);
    expect(releases).toHaveLength(2);
    releases[1]?.(null);
    await advance(IDLE_MS);
    expect(releases).toHaveLength(2);
  });

  test("a refresh wanted within a few seconds is not left to the idle timer", async () => {
    // A transcript read failed: it is tried again soon, whatever the status poll's own rhythm.
    const { clock, advance } = manualClock();
    let runs = 0;
    const refresher = createRefresher(async () => {
      runs++;
      return IDLE_MS;
    }, clock);
    await refresher.now();
    refresher.within(BUSY_MS);
    await advance(BUSY_MS);
    expect(runs).toBe(2);
    // Asked for while a run is under way: honoured when that run ends, even if it wants no timer.
    let release: () => void = () => undefined;
    const waiting = createRefresher(async () => {
      runs++;
      await new Promise<void>((resolve) => (release = resolve));
      return null;
    }, clock);
    runs = 0;
    void waiting.now();
    waiting.within(BUSY_MS);
    release();
    await advance(0);
    expect(runs).toBe(1);
    await advance(BUSY_MS);
    expect(runs).toBe(2);
    // An earlier timer is never pushed back by a later wish.
    const eager = createRefresher(async () => {
      runs++;
      return 1_000;
    }, clock);
    runs = 0;
    await eager.now();
    eager.within(BUSY_MS);
    await advance(1_000);
    expect(runs).toBe(2);
  });
});
