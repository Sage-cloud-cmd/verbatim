import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { JobErrorCode } from "@verbatim/contract";
import { JobFailure, type Platforms } from "@verbatim/core";
import {
  claimNextJob,
  type DataPaths,
  type Db,
  finishJob,
  type JobRow,
  type JobStage,
  recordHeartbeat,
  releaseJob,
  renewLease,
  reportProgress,
  requeueExpiredLeases,
  type SecretBox,
} from "@verbatim/db";
import { cleanUp } from "./cleanup";
import type { WorkerSettings } from "./config";
import { type JobContext, LeaseLost } from "./context";
import { runNotes } from "./jobs/notes";
import { runTranscribe } from "./jobs/transcribe";

export type WorkerDeps = {
  db: Db;
  platforms: Platforms;
  paths: DataPaths;
  box: SecretBox;
  settings: WorkerSettings;
  now?: () => number;
  log?: (message: string) => void;
};

type Running = { controller: AbortController; done: Promise<void>; shutdown: boolean };

/**
 * The queue consumer: claims up to `concurrency` jobs, renews their leases while they run,
 * aborts them at the wall-clock limit, and records the outcome. A job whose lease is lost
 * (the queue gave it to someone else) is abandoned without writing anything.
 */
export function createWorker(deps: WorkerDeps) {
  const { db, settings } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((message: string) => console.log(message));
  const running = new Map<string, Running>();
  const timers: ReturnType<typeof setInterval>[] = [];
  let stopping = false;
  let ticking = false;

  function progressReporter(job: JobRow) {
    let last = { stage: "", percent: -1, at: 0 };
    return (stage: JobStage, percent: number) => {
      const rounded = Math.round(percent);
      const at = now();
      const changed = stage !== last.stage || (rounded !== last.percent && at - last.at >= 1_000);
      if (!changed) return;
      last = { stage, percent: rounded, at };
      reportProgress(db, job.id, settings.workerId, stage, rounded);
    };
  }

  function failure(
    error: unknown,
    timedOut: boolean,
  ): { code: JobErrorCode; detail: string | null } {
    if (timedOut) {
      return {
        code: "timed_out",
        detail: `超过 ${Math.round(settings.jobTimeoutMs / 60_000)} 分钟上限`,
      };
    }
    if (error instanceof JobFailure) return { code: error.code, detail: error.detail };
    return { code: "internal", detail: null };
  }

  async function run(job: JobRow, entry: Running): Promise<void> {
    const { controller } = entry;
    let lost = false;
    let timedOut = false;
    const renew = setInterval(() => {
      try {
        if (!renewLease(db, job.id, settings.workerId, settings.leaseMs, now())) {
          lost = true;
          controller.abort(new Error("lease lost"));
        }
      } catch (error) {
        // A busy database is transient; the next renewal (well inside the lease) tries again.
        log(`lease renewal for ${job.id} failed: ${(error as Error)?.message ?? error}`);
      }
    }, settings.renewEveryMs);
    const deadline = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("timed out"));
    }, settings.jobTimeoutMs);
    const workDir = join(deps.paths.work, job.id);
    mkdirSync(workDir, { recursive: true });
    const ctx: JobContext = {
      db,
      platforms: deps.platforms,
      paths: deps.paths,
      box: deps.box,
      settings,
      job,
      signal: controller.signal,
      workDir,
      progress: progressReporter(job),
      now,
    };
    try {
      await (job.kind === "transcribe" ? runTranscribe(ctx) : runNotes(ctx));
      log(`job ${job.id} (${job.kind}) succeeded`);
    } catch (error) {
      if (lost || error instanceof LeaseLost) {
        log(`job ${job.id} lost its lease; result dropped`);
      } else if (entry.shutdown) {
        releaseJob(db, job.id, settings.workerId);
        log(`job ${job.id} handed back to the queue for shutdown`);
      } else {
        const { code, detail } = failure(error, timedOut);
        finishJob(db, job.id, settings.workerId, { state: "failed", code, detail }, now());
        const reason = error instanceof JobFailure ? "" : ` (${(error as Error)?.name ?? "error"})`;
        log(`job ${job.id} (${job.kind}) failed: ${code}${reason}`);
      }
    } finally {
      clearInterval(renew);
      clearTimeout(deadline);
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  /** Takes back expired leases, then claims jobs until the worker is full. */
  function tick(): number {
    if (stopping || ticking) return 0;
    ticking = true;
    try {
      requeueExpiredLeases(db, now());
      let claimed = 0;
      while (running.size < settings.concurrency && !stopping) {
        const job = claimNextJob(db, settings.workerId, settings.leaseMs, now());
        if (!job) break;
        const entry: Running = {
          controller: new AbortController(),
          done: Promise.resolve(),
          shutdown: false,
        };
        entry.done = run(job, entry)
          .catch((error) =>
            log(`job ${job.id} could not be recorded: ${(error as Error)?.message}`),
          )
          .finally(() => running.delete(job.id));
        running.set(job.id, entry);
        claimed++;
      }
      return claimed;
    } finally {
      ticking = false;
    }
  }

  /** Timer callbacks must never throw: an uncaught error would take the whole worker down. */
  function safely(what: string, work: () => unknown): void {
    try {
      work();
    } catch (error) {
      log(`${what} failed: ${(error as Error)?.message ?? error}`);
    }
  }

  function beat(): void {
    recordHeartbeat(db, settings.workerId, now());
  }

  function housekeep(): void {
    try {
      cleanUp(db, deps.paths, { mediaRetentionMs: settings.mediaRetentionMs, now: now() });
    } catch (error) {
      log(`cleanup failed: ${(error as Error)?.message ?? error}`);
    }
  }

  return {
    tick,
    beat,
    housekeep,

    start(): void {
      beat();
      housekeep();
      tick();
      timers.push(setInterval(() => safely("poll", tick), settings.pollEveryMs));
      timers.push(setInterval(() => safely("heartbeat", beat), settings.heartbeatEveryMs));
      timers.push(setInterval(housekeep, settings.cleanupEveryMs));
    },

    /** Waits for every running job to finish (tests use this after `tick`). */
    async idle(): Promise<void> {
      while (running.size > 0) await Promise.all([...running.values()].map((r) => r.done));
    },

    /** Stops claiming and hands running jobs back to the queue so another worker resumes them. */
    async stop(): Promise<void> {
      stopping = true;
      for (const timer of timers) clearInterval(timer);
      for (const entry of running.values()) {
        entry.shutdown = true;
        entry.controller.abort(new Error("worker stopping"));
      }
      await Promise.all([...running.values()].map((r) => r.done));
    },
  };
}

export type Worker = ReturnType<typeof createWorker>;
