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
 * A job that has gone this far past what was expected of it is late: nothing says any more when
 * it will end, whatever its progress promises. It is also how long the person is asked to wait
 * before asking again about such a job, and how long a file may take to arrive through an upload
 * link before that is the person's to look at.
 */
export const LONG_ETA_SECONDS = 180;
/**
 * Model rounds DeepTutor gives one turn (its agent loop's DEFAULT_MAX_ROUNDS); every call that
 * holds on for a transcript takes one.
 */
export const TURN_ROUNDS = 8;
/**
 * Of those, the rounds a turn needs besides waiting: loading the tools, the call that started the
 * wait (transcribe_video), and the answer. Further pages of a long transcript can still be read in
 * the rounds DeepTutor adds for a turn to settle in.
 */
export const RESERVED_ROUNDS = 3;
/**
 * How many more calls a transcript is still worth waiting for in the turn it was asked in: the
 * rounds the turn has left for it. A transcript further away than this many of the server's waits
 * cannot be there before the turn runs out, and only then is it not waited for: the answer gives
 * what is recognised so far and when the rest will be.
 */
export const WAITS_AHEAD = TURN_ROUNDS - RESERVED_ROUNDS;
/**
 * How far an estimate may be stretched from what it was measured on. A job always spends some
 * seconds that do not grow with the video (being picked up, fetching, the first chunk), and an
 * estimate that multiplies those says more about the start-up than about the video: so a past
 * run speaks for videos up to this many times its length, and a job's own progress for the rest
 * of it once a quarter is done.
 */
export const MAX_STRETCH = 4;
/**
 * How far past what its progress promised a job may run before that progress is no longer believed:
 * still at the same percentage this long after the time it said it would be done, it is stuck
 * where progress does not show (a chunk in its retries, the backup taking over a stretch).
 */
export const OVERRUN_SECONDS = 50;

/**
 * What earlier readings of a running job's progress promised, kept by the server across calls (one
 * call holds on for a fraction of the time a job can be stuck): per video and stage, the progress
 * last seen, the age of the job by which that progress said it would be done, and the age it was
 * last seen at (a lower one is a new attempt).
 */
export type ProgressLog = Map<string, { progress: number; endAge: number; lastAge: number }>;

/** Entries a log keeps at most; the oldest go first. */
const PROGRESS_LOG_SIZE = 10_000;

/**
 * The calls one turn has made about one video, kept by the server across calls (it cannot see the
 * turns themselves): how many, and when the last one ended. Calls that follow each other within
 * `SERIES_GAP_MS` are one turn's; a call after a longer pause (the person asking again later) or
 * one that submits or retries starts a fresh series, with the turn's whole budget. Whatever the
 * state, the turn has `1 + WAITS_AHEAD` calls for a video: past that nothing is waited for.
 */
export type WaitSeries = Map<string, { calls: number; lastEndMs: number }>;

/** Longer than a model takes between two calls in one turn, shorter than a person asking again. */
export const SERIES_GAP_MS = 90_000;

/** This call's place in its series (1 for the first), counting it in. */
export function seriesCall(series: WaitSeries, key: string, nowMs: number, fresh: boolean): number {
  const seen = series.get(key);
  const calls = !fresh && seen && nowMs - seen.lastEndMs <= SERIES_GAP_MS ? seen.calls + 1 : 1;
  if (!seen && series.size >= PROGRESS_LOG_SIZE) {
    const oldest = series.keys().next().value;
    if (oldest !== undefined) series.delete(oldest);
  }
  series.set(key, { calls, lastEndMs: nowMs });
  return calls;
}

/** The call has ended: when, for the next one to be told apart; a settled video needs none. */
export function seriesEnd(series: WaitSeries, key: string, nowMs: number, settled: boolean): void {
  const seen = series.get(key);
  if (settled) series.delete(key);
  else if (seen) seen.lastEndMs = nowMs;
}

/**
 * Whether the job's progress has been outrun: the same percentage as when it last promised an end,
 * more than `OVERRUN_SECONDS` past that end. A new percentage, or a new attempt, makes a new
 * promise from this reading.
 */
function outrun(
  log: ProgressLog,
  key: string,
  reading: { progress: number; age: number; promisedSeconds: number },
): boolean {
  const seen = log.get(key);
  if (!seen || seen.progress !== reading.progress || reading.age < seen.lastAge) {
    if (log.size >= PROGRESS_LOG_SIZE) {
      const oldest = log.keys().next().value;
      if (oldest !== undefined) log.delete(oldest);
    }
    log.set(key, {
      progress: reading.progress,
      endAge: reading.age + reading.promisedSeconds,
      lastAge: reading.age,
    });
    return false;
  }
  seen.lastAge = reading.age;
  return reading.age > seen.endAge + OVERRUN_SECONDS;
}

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
  /** `later` because the turn has no call left for this video, not because the job is late. */
  outOfTurn?: boolean;
};

/** One signal that aborts when either does: what a sleep should wake for. */
function either(a: AbortSignal | undefined, b: AbortSignal | undefined): AbortSignal | undefined {
  return a && b ? AbortSignal.any([a, b]) : (a ?? b);
}

/** How long the transcript still needs, and what says so. */
type Estimate = { seconds: number; basis: Exclude<McpEtaBasis, "recheck"> };

/**
 * What can be said about a job that is neither ready nor failed: how long it still needs, null
 * when nothing says, and how far it is past what was expected of it (its whole age while nothing
 * was expected: queued, or fetching a video of unknown length).
 */
type Outlook = { estimate: Estimate | null; overdueSeconds: number | null };

/** Rounded up to the step. Zero is reserved for a transcript that is ready. */
function roundEta(seconds: number): number {
  return Math.max(ETA_STEP_SECONDS, Math.ceil(seconds / ETA_STEP_SECONDS) * ETA_STEP_SECONDS);
}

/**
 * How long the transcript still needs, and how late the job is; null without the job's age. Three
 * things can say how long:
 * - the video's length at the pace of comparable finished runs, less the time already spent,
 *   for as long as that leaves anything;
 * - once a quarter is transcribed, the job's own progress over its own running time: the same
 *   job measured over all of it, so it does not depend on which seconds a call watched;
 * - while the audio is fetched, once a quarter of it is in, the rest of the download at its pace:
 *   a least, since recognising the audio comes after it (the video's length is often unknown
 *   until then, so nothing else can be said).
 * Where history and progress both speak, the sooner one is taken: progress counts the start-up in
 * with the pace and so runs long early on, history may be from slower days, and nobody is sent
 * away unless both agree. A download slower than history expected of the whole job is believed
 * over it. Never a figure from the length alone: without the job's age there is no estimate.
 */
function outlook(video: VideoDetail, facts: Facts): Outlook | null {
  const state = video.transcript;
  const age = facts.ageSeconds;
  if (age === null) return null;
  const pace = state.state === "queued" ? null : facts.pace;
  const expected =
    pace === null || video.durationMs === null ? 0 : video.durationMs / 1000 / pace.speed;
  const byHistory: Estimate | null =
    pace !== null && expected > age ? { seconds: expected - age, basis: pace.basis } : null;
  const byProgress: Estimate | null =
    state.state === "transcribing" && state.progress * MAX_STRETCH >= 100
      ? { seconds: (age * (100 - state.progress)) / state.progress, basis: "progress" }
      : null;
  const fetched = state.state === "fetching" ? (state.progress ?? 0) : 0;
  const byDownload: Estimate | null =
    fetched * MAX_STRETCH >= 100 && fetched < 100
      ? { seconds: (age * (100 - fetched)) / fetched, basis: "download" }
      : null;
  const recognising =
    byHistory === null || byProgress === null
      ? (byHistory ?? byProgress)
      : byHistory.seconds <= byProgress.seconds
        ? byHistory
        : byProgress;
  const estimate =
    byDownload !== null && (recognising === null || byDownload.seconds > recognising.seconds)
      ? byDownload
      : recognising;
  // Overdue only against an expectation: a job still queued, or fetching a video of unknown
  // length, is not late for having waited (one put back in the queue counts from its first time).
  return { estimate, overdueSeconds: expected > 0 ? age - expected : null };
}

/**
 * Reads the video every second until its transcript is ready or has failed, no worker is there
 * to make it, nothing says when it will end any more, or `waitSeconds` have passed. With
 * `waitSeconds: 0` it reads once and never sleeps. Whatever `read` throws (a video that is
 * missing or someone else's) is passed on.
 *
 * Then: `wait` (call again) only when the transcript will be ready within `horizonSeconds`, or
 * nothing says when but the job is not yet that far past what was expected of it; `later` with
 * the estimate when it is further away. A call that is going to answer `later` with an estimate
 * still holds on to its end: a transcription in progress has more of its text recognised by then
 * for the answer to give, and the estimate is the better for it.
 */
export async function awaitTranscript(options: {
  read: () => Promise<VideoDetail>;
  /** What is known about the job behind a reading that is neither ready nor failed. */
  facts: (video: VideoDetail) => Facts;
  waitSeconds: number;
  /**
   * How far away a transcript may be and still be called for again (`WAITS_AHEAD` of the
   * server's waits): what the rest of the conversation's turn can still wait.
   */
  horizonSeconds: number;
  /** What this server remembers of the video's progress across calls, under `key`. */
  progressLog?: { log: ProgressLog; key: string } | undefined;
  /**
   * How many more calls this turn can still make for the video after this one (`WaitSeries`);
   * at 0 nothing is waited for any more, whatever the state. `WAITS_AHEAD` when unknown.
   */
  callsLeft?: number | undefined;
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
    const memory = options.progressLog;
    if (state === "ready" || state === "failed") {
      memory?.log.delete(`${memory.key}:fetching`);
      memory?.log.delete(`${memory.key}:transcribing`);
    }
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
    // Late: nothing says any more when this job ends. A download that shows its progress says;
    // otherwise a job this far past what was expected of it is late whatever its progress
    // promises. A job that nothing was expected of yet (queued, or fetching a video of unknown
    // length) is never late for its age: how long the turn can wait decides for it.
    // A promise from progress that has not held: the job is stuck where progress does not show.
    const fromProgress =
      view?.estimate && (view.estimate.basis === "progress" || view.estimate.basis === "download")
        ? view.estimate
        : null;
    const stuck =
      fromProgress !== null &&
      memory !== undefined &&
      facts.ageSeconds !== null &&
      outrun(memory.log, `${memory.key}:${state}`, {
        progress: video.transcript.state === "queued" ? 0 : (video.transcript.progress ?? 0),
        age: facts.ageSeconds,
        promisedSeconds: fromProgress.seconds,
      });
    const late =
      stuck ||
      (view !== null &&
        view.estimate?.basis !== "download" &&
        view.overdueSeconds !== null &&
        view.overdueSeconds > LONG_ETA_SECONDS);
    if (late) {
      // Not an estimate: when to ask again. Nothing says when this job will end, and holding on
      // would only spend the turn.
      return { ...held, next: "later", etaSeconds: LONG_ETA_SECONDS, etaBasis: "recheck" };
    }
    const ahead = view?.estimate ?? null;
    const estimate = {
      etaSeconds: ahead === null ? null : roundEta(ahead.seconds),
      etaBasis: ahead?.basis ?? null,
    };
    const now = clock.now();
    const stopping = options.stop?.aborted === true;
    if (now >= deadline || stopping) {
      if (ahead !== null && ahead.seconds > options.horizonSeconds) {
        return { ...held, next: "later", ...estimate };
      }
      // The turn has no call left for it, and nothing says it would be ready by then anyway.
      if (ahead === null && (options.callsLeft ?? WAITS_AHEAD) <= 0 && !stopping) {
        return {
          ...held,
          next: "later",
          etaSeconds: LONG_ETA_SECONDS,
          etaBasis: "recheck",
          outOfTurn: true,
        };
      }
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
