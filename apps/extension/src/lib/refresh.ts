import type { NotesState, VideoDetail, VideoSummary } from "@verbatim/contract";

// When the in-page panel and launcher ask the server again. Every state keeps polling while the
// page is visible — a failed or finished video can still change on the website (a key fixed, notes
// regenerated or edited, the video transcribed again), and the panel must pick that up by itself.

/** Notes being written: often enough that the draft appears as it is written, like the website. */
export const DRAFT_MS = 1_500;
/**
 * A video transcribed for the first time: how often the text recognised so far is asked for, the
 * website's own rhythm (`TEXT_SO_FAR_POLL_MS`).
 */
export const SO_FAR_MS = 2_000;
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
 * How long to wait before asking again after a request got no usable answer, by how many have
 * failed in a row: at the busy rhythm at first, since most stalls on a long link pass in seconds,
 * then less and less often against a server that stays away, and never slower than idle.
 */
export function retryDelay(failures: number): number {
  return Math.min(IDLE_MS, BUSY_MS * 2 ** Math.max(0, failures - 2));
}

/**
 * The revision of the transcript there is to read, as far as this record says: null for none, or
 * for not known yet (a summary from a server that does not say). A video's detail and a later
 * summary of it may disagree; revisions only go up, so the higher one is the newer.
 */
export function transcriptRevision(
  video: Pick<VideoDetail, "transcriptInfo" | "transcriptRevision">,
): number | null {
  return Math.max(video.transcriptInfo?.revision ?? 0, video.transcriptRevision ?? 0) || null;
}

/**
 * Whether the transcript must be read (again): there is one to read and it is not the revision on
 * screen. While a video is transcribed again the previous transcript stays readable, and a new
 * revision (say, with speakers told apart) replaces it as soon as it lands.
 */
export function transcriptDue(
  video: Pick<VideoDetail, "transcriptInfo" | "transcriptRevision">,
  shownRevision: number | null,
): boolean {
  const revision = transcriptRevision(video);
  return revision !== null && revision !== shownRevision;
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
 * Runs `refresh` one at a time: again after the delay it returns, right away on `now()`, on
 * `soon()` no sooner than `MIN_GAP_MS` after the last start, and on `within(ms)` no later than
 * that. A request while one is running runs once more afterwards, so nothing asked for is lost.
 * `restart()` is for when what is being refreshed has changed (the page moved to another video):
 * the run under way is abandoned — whatever it returns is ignored — and a new one starts at once
 * instead of queueing behind it. `running()` says whether a run is under way.
 */
export function createRefresher(refresh: () => Promise<number | null>, clock: Clock) {
  let timer: unknown;
  /** When the timer fires; infinity while none is set. */
  let due = Number.POSITIVE_INFINITY;
  /** The latest moment asked for by `within` while a run was under way. */
  let wanted = Number.POSITIVE_INFINITY;
  let running = false;
  let again = false;
  let stopped = false;
  let lastStart = Number.NEGATIVE_INFINITY;
  let run = 0;

  const unschedule = () => {
    clock.clearTimeout(timer);
    due = Number.POSITIVE_INFINITY;
  };

  const schedule = (ms: number) => {
    unschedule();
    due = clock.now() + ms;
    timer = clock.setTimeout(() => void now(), ms);
  };

  async function start(): Promise<void> {
    unschedule();
    running = true;
    again = false;
    wanted = Number.POSITIVE_INFINITY;
    lastStart = clock.now();
    const mine = ++run;
    let delay: number | null = null;
    try {
      delay = await refresh();
    } catch {
      delay = null;
    }
    // Abandoned by `restart()`: the run that replaced it owns the state now.
    if (mine !== run) return;
    running = false;
    if (stopped) return;
    if (again) {
      void start();
      return;
    }
    const sooner = wanted - clock.now();
    const wait = delay === null ? sooner : Math.min(delay, sooner);
    if (Number.isFinite(wait)) schedule(Math.max(0, wait));
  }

  async function now(): Promise<void> {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    await start();
  }

  function soon(): void {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    const wait = lastStart + MIN_GAP_MS - clock.now();
    if (wait <= 0) void start();
    else if (due > clock.now() + wait) schedule(wait);
  }

  function within(ms: number): void {
    if (stopped) return;
    const at = clock.now() + ms;
    if (running) wanted = Math.min(wanted, at);
    else if (due > at) schedule(ms);
  }

  function restart(): void {
    if (stopped) return;
    void start();
  }

  function stop(): void {
    stopped = true;
    unschedule();
  }

  return { now, soon, within, restart, stop, running: () => running };
}
