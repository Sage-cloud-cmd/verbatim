import { hostname } from "node:os";
import { intFromEnv, newId, type RuntimeConfig, runtimeConfig } from "@verbatim/db";

export type WorkerSettings = {
  workerId: string;
  /**
   * Transcriptions run at once (`WORKER_CONCURRENCY`, 1 to 4, default 3). Each sends up to 16 百炼
   * requests side by side, so three on one key stay near 300 a minute, half of the 600 allowed.
   */
  concurrency: number;
  /**
   * Notes written at once (`WORKER_NOTES_CONCURRENCY`, 1 to 4), beside the transcriptions: a
   * notes job only waits on its model, and must not wait for a transcription slot behind other
   * videos.
   */
  notesConcurrency: number;
  /** Wall-clock limit per job; the job is aborted and fails with `timed_out`. */
  jobTimeoutMs: number;
  maxDurationMs: number;
  /** A lease not renewed within this long is taken back by the queue. */
  leaseMs: number;
  renewEveryMs: number;
  /** How often, at most, a running job's stage and percentage are saved for the page to show. */
  progressEveryMs: number;
  /** How often, at most, the text a transcription has recognised so far is saved for reading. */
  soFarEveryMs: number;
  /** How often the queue is looked at for a job to take. */
  pollEveryMs: number;
  /** How often leases nobody renews are taken back. */
  sweepEveryMs: number;
  heartbeatEveryMs: number;
  cleanupEveryMs: number;
  /** How often videos without a cover are looked at (a few at a time). */
  coverEveryMs: number;
};

/**
 * How long running jobs get to finish when the worker is told to stop (a release restarts it):
 * most transcriptions are done within one to four minutes. `TimeoutStopSec` in
 * `deploy/verbatim-worker.service` must stay above this, or systemd kills the worker mid-wait.
 */
export const SHUTDOWN_DRAIN_MS = 240_000;

export type WorkerConfig = RuntimeConfig & { settings: WorkerSettings };

export function workerConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  const runtime = runtimeConfig(env);
  return {
    ...runtime,
    settings: {
      workerId: `${hostname()}:${process.pid}:${newId().slice(0, 6)}`,
      concurrency: intFromEnv(env, "WORKER_CONCURRENCY", 3, 1, 4),
      // 4: a whole lesson series arrives at once; at 2, six notes of 2–5 minutes each queued for
      // ten minutes on 2026-12-09. Each is a few requests at a time to the model, not local work.
      notesConcurrency: intFromEnv(env, "WORKER_NOTES_CONCURRENCY", 4, 1, 4),
      jobTimeoutMs: intFromEnv(env, "VERBATIM_JOB_TIMEOUT_MINUTES", 90) * 60_000,
      maxDurationMs: runtime.maxDurationMs,
      leaseMs: 90_000,
      renewEveryMs: 20_000,
      progressEveryMs: 1_000,
      soFarEveryMs: 1_000,
      pollEveryMs: 500,
      sweepEveryMs: 10_000,
      heartbeatEveryMs: 15_000,
      cleanupEveryMs: 3_600_000,
      coverEveryMs: 60_000,
    },
  };
}
