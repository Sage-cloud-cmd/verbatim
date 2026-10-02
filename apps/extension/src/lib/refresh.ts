import type { NotesState, VideoDetail, VideoSummary } from "@verbatim/contract";

// When the in-page panel and launcher ask the server again. Every state keeps polling while the
// page is visible — a failed or finished video can still change on the website (a key fixed, notes
// regenerated or edited, the video transcribed again), and the panel must pick that up by itself.

/** Notes being written: often enough that the draft appears as it is written, like the website. */
export const DRAFT_MS = 1_500;
/** Transcript or notes queued or running. */
export const BUSY_MS = 3_000;
/** Nothing running: failed, ready, no notes, not imported, not connected. */
export const IDLE_MS = 30_000;
/** Refreshes asked for by focus or visibility come at most this often. */
export const MIN_GAP_MS = 2_000;

export type Progress = Pick<VideoSummary, "transcript" | "notes">;

/**
 * Milliseconds until the next refresh, or null for none: a hidden page waits until it is shown
 * again. `video` is null when there is no video to watch (not imported, not connected).
 */
export function nextRefreshDelay(video: Progress | null, visible: boolean): number | null {
  if (!visible) return null;
  if (!video) return IDLE_MS;
  if (video.notes.state === "generating") return DRAFT_MS;
  const transcript = video.transcript.state;
  if (
    transcript === "queued" ||
    transcript === "fetching" ||
    transcript === "transcribing" ||
    video.notes.state === "queued"
  ) {
    return BUSY_MS;
  }
  return IDLE_MS;
}

/**
 * Whether the transcript must be read (again): there is one to read and it is not the revision on
 * screen. While a video is transcribed again the previous transcript stays readable, and a new
 * revision (say, with speakers told apart) replaces it as soon as it lands.
 */
export function transcriptDue(
  video: Pick<VideoDetail, "transcript" | "transcriptInfo">,
  shownRevision: number | null,
): boolean {
  const readable = video.transcript.state === "ready" || video.transcriptInfo !== null;
  return readable && (video.transcriptInfo?.revision ?? 0) !== shownRevision;
}

/**
 * Whether to ask for the notes on this refresh. Ready notes are asked every time, since an edit on
 * the website changes them without changing the state; while notes are queued, written or failed,
 * the previous version is read once to stay on screen.
 */
export function notesDue(state: NotesState, readOnce: boolean): boolean {
  switch (state.state) {
    case "ready":
      return true;
    case "queued":
    case "generating":
    case "failed":
      return !readOnce;
    default:
      return false;
  }
}

export type Clock = {
  now: () => number;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

/**
 * Runs `refresh` one at a time: again after the delay it returns, right away on `now()`, and on
 * `soon()` no sooner than `MIN_GAP_MS` after the last start. A request while one is running runs
 * once more afterwards, so nothing asked for is lost.
 */
export function createRefresher(refresh: () => Promise<number | null>, clock: Clock) {
  let timer: unknown;
  let running = false;
  let again = false;
  let stopped = false;
  let lastStart = Number.NEGATIVE_INFINITY;

  const schedule = (ms: number) => {
    clock.clearTimeout(timer);
    timer = clock.setTimeout(() => void now(), ms);
  };

  async function now(): Promise<void> {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    clock.clearTimeout(timer);
    running = true;
    lastStart = clock.now();
    let delay: number | null = null;
    try {
      delay = await refresh();
    } catch {
      delay = null;
    } finally {
      running = false;
    }
    if (stopped) return;
    if (again) {
      again = false;
      void now();
    } else if (delay !== null) {
      schedule(delay);
    }
  }

  function soon(): void {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    const wait = lastStart + MIN_GAP_MS - clock.now();
    if (wait <= 0) void now();
    else schedule(wait);
  }

  function stop(): void {
    stopped = true;
    clock.clearTimeout(timer);
  }

  return { now, soon, stop };
}
