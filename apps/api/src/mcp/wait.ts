import type { McpEtaBasis, McpNext, TranscriptState, VideoDetail } from "@verbatim/contract";

// Holding a tool call open until the transcript is ready, and telling the client how it is going.
// The worker is another process sharing the database, so the only way to see it move is to read
// the video again. What to do when the call stops holding on is decided here, from what the
// server knows: whether a worker is there at all, how long the job has been going, how long the
// video is and how fast comparable ones went. Never from the video's length against a threshold,
// and never by leaving the model to count its calls.

/** How often the video is read while a call holds on. */
export const POLL_INTERVAL_MS = 1_000;
/**
 * A transcript further away than this is not worth holding the conversation for. Nor is a job
 * that has gone this far past what was expected of it: nothing says any more when it will end.
 */
export const LONG_ETA_SECONDS = 180;
/**
 * How far an estimate may be stretched from what it was measured on. A job always spends some
 * seconds that do not grow with the video (being picked up, fetching, the first chunk), and an
 * estimate that multiplies those says more about the start-up than about the video: so a past
 * run speaks for videos up to this many times its length, and a job's own progress for the rest
 * of it once a quarter is done.
 */
export const MAX_STRETCH = 4;
/** How many of the latest comparable runs the pace is taken from. */
export const RECENT_RUNS = 5;
/**
 * Seconds of audio recognised per second, assumed until one comparable transcription has run on
 * this server. A fallback, not a measurement: half of what the main engine did when this was
 * written (40 to 50), so that the first estimates err on the long side.
 */
export const DEFAULT_SPEED = 20;
/** ETAs are rounded up to a multiple of this; anything finer would be false precision. */
export const ETA_STEP_SECONDS = 5;

export type WaitClock = {
  /** Milliseconds; only differences are used. */
  now(): number;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
};

export const systemClock: WaitClock = {
  now: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener("abort", done, { once: true });
    }),
};

/** The call was cancelled or its client went away; nobody is left to answer. */
export class WaitAborted extends Error {
  constructor() {
    super("the request was cancelled while waiting for the transcript");
    this.name = "WaitAborted";
  }
}

/** One finished speech recognition: how long the audio was, and how long the job ran for it. */
export type Run = { durationMs: number; elapsedMs: number };

/** Seconds of audio per second of running, and whether that was measured or is the fallback. */
export type Pace = { speed: number; basis: "history" | "default" };

/**
 * The pace to expect, from finished runs of comparable length: the fastest of them. The slower
 * ones were held up by something that is not the video (a throttled provider, a slow download,
 * the wait for speakers that used to be part of the job), and sending someone away over a pace
 * the server has since beaten is the costlier mistake; a job that does turn out slow is caught
 * by its own progress and age. Without any run it is `DEFAULT_SPEED`, and says so.
 */
export function paceFrom(runs: readonly Run[]): Pace {
  const speeds = runs
    .filter((run) => run.durationMs > 0 && run.elapsedMs > 0)
    .map((run) => run.durationMs / run.elapsedMs);
  if (speeds.length === 0) return { speed: DEFAULT_SPEED, basis: "default" };
  return { speed: Math.max(...speeds), basis: "history" };
}

/** What the server can see of a transcription at one moment, beside the video's own state. */
export type Facts = {
  /** Whether a worker has been seen lately. Without one nothing queued or running moves. */
  workerAlive: boolean;
  /**
   * Seconds the job has waited in the queue (while queued), or run since a worker took it
   * (fetching, transcribing); null when that cannot be told.
   */
  ageSeconds: number | null;
  /** The pace to expect for a video of this length; null while the length is unknown. */
  pace: Pace | null;
};

/**
 * Where a video stood when the call stopped holding on, and what the model should do about it.
 * `etaSeconds` and `etaBasis` are the contract's `eta_seconds` and `eta_basis`; `ageSeconds` is
 * `Facts.ageSeconds` at that moment, for saying how long a late job has been going.
 */
export type Held = {
  video: VideoDetail;
  next: McpNext;
  etaSeconds: number | null;
  etaBasis: McpEtaBasis | null;
  ageSeconds: number | null;
  /** The server was told to stop while the transcript was still being waited for. */
  serverStopping?: boolean;
};

/** One signal that aborts when either does: what a sleep should wake for. */
function either(a: AbortSignal | undefined, b: AbortSignal | undefined): AbortSignal | undefined {
  return a && b ? AbortSignal.any([a, b]) : (a ?? b);
}

/** How long the transcript still needs, and what says so. */
type Estimate = { seconds: number; basis: Exclude<McpEtaBasis, "recheck"> };

/** Rounded up to the step. Zero is reserved for a transcript that is ready. */
function roundEta(seconds: number): number {
  return Math.max(ETA_STEP_SECONDS, Math.ceil(seconds / ETA_STEP_SECONDS) * ETA_STEP_SECONDS);
}

/**
 * How long the transcript still needs, null when nothing says, or that the job is late and
 * nothing can say any more. Two things can say:
 * - the video's length at the pace of comparable finished runs, less the time already spent,
 *   for as long as that leaves anything;
 * - once a quarter is transcribed, the job's own progress over its own running time: the same
 *   job measured over all of it, so it does not depend on which seconds a call watched.
 * Where both speak, the sooner one is taken: progress counts the start-up in with the pace and
 * so runs long early on, history may be from slower days, and nobody is sent away unless both
 * agree. A job more than `LONG_ETA_SECONDS` past what history expected of it (past any time at
 * all while it sits in the queue, or fetches a video whose length is still unknown) is late,
 * whatever its progress promises. Never a figure from the length alone: without the job's age
 * there is no estimate.
 */
function outlook(video: VideoDetail, facts: Facts): Estimate | "late" | null {
  const state = video.transcript;
  const age = facts.ageSeconds;
  if (age === null) return null;
  const pace = state.state === "queued" ? null : facts.pace;
  const expected =
    pace === null || video.durationMs === null ? 0 : video.durationMs / 1000 / pace.speed;
  if (age - expected > LONG_ETA_SECONDS) return "late";
  const byHistory: Estimate | null =
    pace !== null && expected > age ? { seconds: expected - age, basis: pace.basis } : null;
  const byProgress: Estimate | null =
    state.state === "transcribing" && state.progress * MAX_STRETCH >= 100
      ? { seconds: (age * (100 - state.progress)) / state.progress, basis: "progress" }
      : null;
  if (byHistory === null || byProgress === null) return byHistory ?? byProgress;
  return byHistory.seconds <= byProgress.seconds ? byHistory : byProgress;
}

/**
 * Reads the video every second until its transcript is ready or has failed, no worker is there
 * to make it, it is clear the wait would be too long, or `waitSeconds` have passed. With
 * `waitSeconds: 0` it reads once and never sleeps. Whatever `read` throws (a video that is
 * missing or someone else's) is passed on.
 */
export async function awaitTranscript(options: {
  read: () => Promise<VideoDetail>;
  /** What is known about the job behind a reading that is neither ready nor failed. */
  facts: (video: VideoDetail) => Facts;
  waitSeconds: number;
  signal?: AbortSignal | undefined;
  /**
   * Aborts when the server is told to stop. The call then answers at once with one last reading,
   * as if its time were up: a server that is stopping does not keep its callers, or itself, waiting.
   */
  stop?: AbortSignal | undefined;
  clock?: WaitClock | undefined;
  /** Sees every reading, in order, before any decision is taken on it. */
  onRead?: ((video: VideoDetail) => void | Promise<void>) | undefined;
}): Promise<Held> {
  const clock = options.clock ?? systemClock;
  const deadline = clock.now() + options.waitSeconds * 1000;
  for (;;) {
    if (options.signal?.aborted) throw new WaitAborted();
    const video = await options.read();
    await options.onRead?.(video);
    const state = video.transcript.state;
    if (state === "ready") {
      return { video, next: "read", etaSeconds: 0, etaBasis: null, ageSeconds: null };
    }
    if (state === "failed") {
      return { video, next: "failed", etaSeconds: null, etaBasis: null, ageSeconds: null };
    }

    const facts = options.facts(video);
    const held = { video, ageSeconds: facts.ageSeconds };
    if (!facts.workerAlive) {
      return { ...held, next: "stalled", etaSeconds: null, etaBasis: null };
    }
    const view = outlook(video, facts);
    if (view === "late") {
      // Not an estimate: when to ask again, the same patience the other way round.
      return { ...held, next: "later", etaSeconds: LONG_ETA_SECONDS, etaBasis: "recheck" };
    }
    const estimate = {
      etaSeconds: view === null ? null : roundEta(view.seconds),
      etaBasis: view?.basis ?? null,
    };
    if (view !== null && view.seconds > LONG_ETA_SECONDS) {
      return { ...held, next: "later", ...estimate };
    }
    const now = clock.now();
    const stopping = options.stop?.aborted === true;
    if (now >= deadline || stopping) {
      return { ...held, next: "wait", ...estimate, serverStopping: stopping };
    }
    await clock.sleep(
      Math.min(POLL_INTERVAL_MS, deadline - now),
      either(options.signal, options.stop),
    );
  }
}

/**
 * Reads every second until `settled` says a reading needs no more waiting, or `waitSeconds` have
 * passed, and gives the last reading either way. With `waitSeconds: 0` it reads once and never
 * sleeps. Whatever `read` throws is passed on. For waits that have nothing to estimate: something
 * a person does (an upload arriving), not something the server does.
 */
export async function pollUntil<T>(options: {
  read: () => Promise<T>;
  settled: (reading: T) => boolean;
  waitSeconds: number;
  signal?: AbortSignal | undefined;
  /** As in `awaitTranscript`: a server told to stop gives the reading it has. */
  stop?: AbortSignal | undefined;
  clock?: WaitClock | undefined;
  /** Sees every reading, in order, before any decision is taken on it. */
  onRead?: ((reading: T) => void | Promise<void>) | undefined;
}): Promise<T> {
  const clock = options.clock ?? systemClock;
  const deadline = clock.now() + options.waitSeconds * 1000;
  for (;;) {
    if (options.signal?.aborted) throw new WaitAborted();
    const reading = await options.read();
    await options.onRead?.(reading);
    const now = clock.now();
    if (options.settled(reading) || now >= deadline || options.stop?.aborted) return reading;
    await clock.sleep(
      Math.min(POLL_INTERVAL_MS, deadline - now),
      either(options.signal, options.stop),
    );
  }
}

export type ProgressUpdate = { progress: number; message: string };
export type SendProgress = (update: ProgressUpdate) => Promise<void>;

/** Out of 100, like every `progress` sent. */
export const PROGRESS_TOTAL = 100;

/**
 * The figure a client shows next to the message. Before transcribing there is no real percentage,
 * so the stages take the first steps; from then on it is the real one, never more than 2 away.
 */
export function progressPercent(state: TranscriptState): number {
  switch (state.state) {
    case "queued":
      return 0;
    case "fetching":
      return 1;
    case "transcribing":
      return Math.max(2, state.progress);
    case "ready":
      return PROGRESS_TOTAL;
    case "failed":
      return 0;
  }
}

/**
 * Passes an update on only when it changes what a person sees (another message or a higher
 * figure), and never lets the figure go down: the protocol does not allow that, so a retry that
 * starts over keeps the figure it had until it passes it.
 */
export function progressReporter(
  send: SendProgress,
): (message: string, percent: number) => Promise<void> {
  let lastMessage: string | null = null;
  let lastProgress = 0;
  return async (message, percent) => {
    const progress = Math.max(lastProgress, percent);
    if (message === lastMessage && progress === lastProgress) return;
    lastMessage = message;
    lastProgress = progress;
    await send({ progress, message });
  };
}
