import type { Segment, VideoDetail } from "@verbatim/contract";
import {
  type Db,
  type JobClock,
  latestHeartbeat,
  readTextSoFar,
  recentTranscriptionRuns,
  type TranscriptionRun,
  transcribeJobClock,
  transcribeRequeuedMs,
  uploadLinkTransferMs,
} from "@verbatim/db";
import { type Facts, MAX_STRETCH, type Pace, paceFrom, RECENT_RUNS } from "./wait";

/**
 * What the server can see of the work behind a video, beyond the video's own state. The waiting
 * tools decide from it; nothing here changes anything. Tests replace it with a scripted one.
 */
export type Pipeline = {
  /** Whether a worker has been seen lately; without one, queued and running jobs do not move. */
  workerAlive(): boolean;
  /** How long the video's transcribe job has been queued and running; null when none is going. */
  jobClock(userId: string, videoId: string): JobClock | null;
  /** How long ago the video was queued for transcription again; null when its job is its first. */
  requeuedMs(userId: string, videoId: string): number | null;
  /** The latest finished speech recognitions of at least this length; everyone's for a null user. */
  recentRuns(query: {
    userId: string | null;
    minDurationMs: number;
    limit: number;
  }): TranscriptionRun[];
  /** How long ago a file started arriving through the upload link; null while none is. */
  uploadingMs(userId: string, linkId: string): number | null;
  /**
   * What the video's running transcription has recognised so far, from its start and without a
   * gap (`TextSoFar` in the contract): its owner's to read while the rest is still out, and gone
   * when the transcript is stored or the attempt ends. Empty while there is none, and for anyone
   * else's video.
   */
  textSoFar(userId: string, videoId: string): Segment[];
};

/** More sentences than the longest video allowed holds: the text so far is read in one go. */
const SO_FAR_SENTENCES = 10_000;

/** The worker writes a heartbeat every 15 s; three missed beats means it is down (as `/api/health` has it). */
const WORKER_ALIVE_MS = 60_000;

export function dbPipeline(db: Db, now: () => number = Date.now): Pipeline {
  return {
    workerAlive() {
      const lastSeen = latestHeartbeat(db);
      return lastSeen !== null && now() - lastSeen.getTime() < WORKER_ALIVE_MS;
    },
    jobClock: (userId, videoId) => transcribeJobClock(db, userId, videoId, now()),
    requeuedMs: (userId, videoId) => transcribeRequeuedMs(db, userId, videoId, now()),
    recentRuns: (query) => recentTranscriptionRuns(db, query),
    uploadingMs: (userId, linkId) => uploadLinkTransferMs(db, userId, linkId, now()),
    textSoFar: (userId, videoId) =>
      readTextSoFar(db, userId, videoId, 0, SO_FAR_SENTENCES).segments,
  };
}

/**
 * The pace to expect for a video this long: from the person's own latest runs of comparable
 * length (their recognition service is their own, and so is its speed), from everyone's when they
 * have none, and the fallback when nobody has.
 */
export function paceFor(pipeline: Pipeline, userId: string, durationMs: number): Pace {
  const comparable = { minDurationMs: durationMs / MAX_STRETCH, limit: RECENT_RUNS };
  const own = pipeline.recentRuns({ userId, ...comparable });
  return paceFrom(own.length > 0 ? own : pipeline.recentRuns({ userId: null, ...comparable }));
}

/**
 * The facts about one person's video, read afresh every time except the pace: finished runs do
 * not change while a call holds on, so it is looked up once, when the video's length is known.
 */
export function factsReader(pipeline: Pipeline, userId: string): (video: VideoDetail) => Facts {
  let pace: Pace | null = null;
  return (video) => {
    const clock = pipeline.jobClock(userId, video.id);
    const queued = video.transcript.state === "queued";
    const ageMs = clock === null ? null : queued ? clock.queuedMs : clock.runningMs;
    if (pace === null && video.durationMs !== null) {
      pace = paceFor(pipeline, userId, video.durationMs);
    }
    return {
      workerAlive: pipeline.workerAlive(),
      ageSeconds: ageMs === null ? null : ageMs / 1000,
      pace,
    };
  };
}
