import type { McpNext, TranscriptState, VideoDetail } from "@verbatim/contract";

// Holding a tool call open until the transcript is ready, and telling the client how it is going.
// The worker is another process sharing the database, so the only way to see it move is to read
// the video again.

/** How often the video is read while a call holds on. */
export const POLL_INTERVAL_MS = 1_000;
/** A transcript further away than this is not worth holding the conversation for. */
export const LONG_ETA_SECONDS = 180;
/** A video longer than this is assumed to take long when its speed cannot be measured. */
export const LONG_VIDEO_MS = 20 * 60_000;
/** How long such a video gets to show measurable progress before the call stops waiting. */
export const LONG_VIDEO_GRACE_SECONDS = 10;
/** Progress has to be watched for this long before it says anything about speed. */
export const ETA_MIN_SPAN_SECONDS = 3;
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

/** Where a video stood when the call stopped holding on, and what the model should do about it. */
export type Held = { video: VideoDetail; next: McpNext; etaSeconds: number | null };

type Sample = { at: number; progress: number };

/**
 * Seconds the transcript still needs, from how far its percentage moved while this call watched.
 * Null when it did not move or was not watched long enough. Never guessed from the video's
 * length: a wrong figure is worse than none.
 */
function measureEta(first: Sample | null, latest: Sample | null): number | null {
  if (first === null || latest === null) return null;
  const elapsed = (latest.at - first.at) / 1000;
  const gained = latest.progress - first.progress;
  if (gained <= 0 || elapsed < ETA_MIN_SPAN_SECONDS) return null;
  const seconds = ((100 - latest.progress) / gained) * elapsed;
  // Zero is reserved for a transcript that is ready; 100% and still saving is "any moment now".
  return Math.max(ETA_STEP_SECONDS, Math.ceil(seconds / ETA_STEP_SECONDS) * ETA_STEP_SECONDS);
}

/**
 * Reads the video every second until its transcript is ready or has failed, it is clear the wait
 * would be too long, or `waitSeconds` have passed. With `waitSeconds: 0` it reads once and never
 * sleeps. Whatever `read` throws (a video that is missing or someone else's) is passed on.
 */
export async function awaitTranscript(options: {
  read: () => Promise<VideoDetail>;
  waitSeconds: number;
  signal?: AbortSignal | undefined;
  clock?: WaitClock | undefined;
  /** Sees every reading, in order, before any decision is taken on it. */
  onRead?: ((video: VideoDetail) => void | Promise<void>) | undefined;
}): Promise<Held> {
  const clock = options.clock ?? systemClock;
  const started = clock.now();
  const deadline = started + options.waitSeconds * 1000;
  let first: Sample | null = null;
  let latest: Sample | null = null;
  for (;;) {
    if (options.signal?.aborted) throw new WaitAborted();
    const video = await options.read();
    await options.onRead?.(video);
    const now = clock.now();
    const state = video.transcript;
    if (state.state === "ready") return { video, next: "read", etaSeconds: 0 };
    if (state.state === "failed") return { video, next: "failed", etaSeconds: null };

    if (state.state !== "transcribing") {
      first = latest = null;
    } else if (latest === null || state.progress < latest.progress) {
      // The first sight of it, or a retry started over: speed is measured from here.
      first = latest = { at: now, progress: state.progress };
    } else {
      latest = { at: now, progress: state.progress };
    }
    const etaSeconds = measureEta(first, latest);
    const long = video.durationMs !== null && video.durationMs > LONG_VIDEO_MS;
    const waited = (now - started) / 1000;

    if (etaSeconds !== null && etaSeconds > LONG_ETA_SECONDS) {
      return { video, next: "later", etaSeconds };
    }
    if (etaSeconds === null && long && waited >= LONG_VIDEO_GRACE_SECONDS) {
      return { video, next: "later", etaSeconds: null };
    }
    if (now >= deadline) {
      return { video, next: etaSeconds === null && long ? "later" : "wait", etaSeconds };
    }
    await clock.sleep(Math.min(POLL_INTERVAL_MS, deadline - now), options.signal);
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
