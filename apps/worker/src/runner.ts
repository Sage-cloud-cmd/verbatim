import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { JobErrorCode } from "@verbatim/contract";
import { JobFailure, type Platforms } from "@verbatim/core";
import {
  claimNextJob,
  type DataPaths,
  type Db,
  finishJob,
  type JobKind,
  type JobRow,
  type JobStage,
  recordHeartbeat,
  releaseJob,
  renewLease,
  reportProgress,
  requeueExpiredLeases,
  type SecretBox,
  videosMissingCover,
} from "@verbatim/db";
import { cleanUp } from "./cleanup";
import type { WorkerSettings } from "./config";
import { type AsrRefusals, type JobContext, LeaseLost } from "./context";
import { saveCover } from "./covers";
import { runNotes } from "./jobs/notes";
import { runTranscribe } from "./jobs/transcribe";
import { createOverviewWriter, OVERVIEW_EVERY_MS } from "./overviews";
import { latestEvery } from "./throttle";

export type WorkerDeps = {
  db: Db;
  platforms: Platforms;
  paths: DataPaths;
  box: SecretBox;
  settings: WorkerSettings;
  now?: () => number;
  log?: (message: string) => void;
};

type Running = {
  kind: JobKind;
  controller: AbortController;
  done: Promise<void>;
  shutdown: boolean;
};
/** Work a finished job left running (see `JobContext.afterwards`). */
type Following = { controller: AbortController; done: Promise<void> };

/** Videos looked at per cover round, and how long one that got no cover waits for another try. */
const COVERS_PER_ROUND = 20;
const COVER_RETRY_MS = 6 * 3_600_000;

/** `12.3s`, for log lines. */
function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * The queue consumer: claims up to `concurrency` transcriptions and `notesConcurrency` notes
 * jobs, renews their leases while they run, aborts them at the wall-clock limit, and records the
 * outcome. A job whose lease is lost (the queue gave it to someone else) is abandoned without
 * writing anything.
 */
export function createWorker(deps: WorkerDeps) {
  const { db, settings } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((message: string) => console.log(message));
  const running = new Map<string, Running>();
  const following = new Set<Following>();
  const asrRefusals: AsrRefusals = new Map();
  const timers: ReturnType<typeof setInterval>[] = [];
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let started = false;
  /** Shutting down: no more jobs are claimed. Running ones may still be finishing (see `stop`). */
  let stopping = false;
  /** The wait for running jobs is over: they are handed back, and what they left running ends. */
  let halting = false;
  /** The shutdown in progress, and what ends its wait for running jobs at once. */
  let stopped: { done: Promise<void>; hurry: () => void } | null = null;
  let ticking = false;

  /** Starts `work` beside the queue; it is over when its promise settles, whichever way. */
  function afterwards(what: string, work: (signal: AbortSignal) => Promise<void>): void {
    const controller = new AbortController();
    if (halting) controller.abort(new Error("worker stopping"));
    const entry: Following = { controller, done: Promise.resolve() };
    entry.done = Promise.resolve()
      .then(() => work(controller.signal))
      .catch((error) => log(`${what} failed: ${(error as Error)?.message ?? error}`))
      .finally(() => following.delete(entry));
    following.add(entry);
  }

  /**
   * What a job reports its progress through. However often it reports, the newest stage and
   * percentage are saved at most once every `progressEveryMs`, and none is left behind: what was
   * reported last during a wait goes out when the wait is over. A report that changes nothing is
   * not written again. `stop` drops what is still waiting, so nothing is saved once the job has
   * ended.
   */
  function progressReporter(job: JobRow) {
    type Reported = { stage: JobStage; percent: number };
    let written: Reported | null = null;
    const saved = latestEvery<Reported>(settings.progressEveryMs, (latest) => {
      if (latest.stage === written?.stage && latest.percent === written.percent) return;
      try {
        reportProgress(db, job.id, settings.workerId, latest.stage, latest.percent);
        written = latest;
      } catch {
        // A busy database: the next report is saved in its place.
      }
    });
    return {
      report: (stage: JobStage, percent: number) =>
        saved.push({ stage, percent: Math.round(percent) }),
      stop: saved.stop,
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
    const progress = progressReporter(job);
    const startedAt = performance.now();
    const took = () => seconds(performance.now() - startedAt);
    // From here on the lease is being renewed: whatever goes wrong, starting the job included (a
    // full disk refuses the scratch directory), must end in the `finally` below. A job that
    // slipped past it would be renewed for ever and stay "running" with nobody working on it.
    try {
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
        progress: progress.report,
        now,
        log,
        asrRefusals,
        afterwards: (work) => afterwards(`what job ${job.id} left running`, work),
      };
      const summary = await (job.kind === "transcribe" ? runTranscribe(ctx) : runNotes(ctx));
      log(`job ${job.id} (${job.kind}) succeeded in ${took()}${summary ? `: ${summary}` : ""}`);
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
        log(`job ${job.id} (${job.kind}) failed after ${took()}: ${code}${reason}`);
      }
    } finally {
      progress.stop();
      clearInterval(renew);
      clearTimeout(deadline);
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  /** Leases nobody renews go back to the queue (or fail, after too many tries). */
  function sweep(): void {
    requeueExpiredLeases(db, now());
  }

  /**
   * The kinds of job there is room for. Each kind has slots of its own, so that notes (which only
   * wait on their model) never queue behind other videos' transcriptions, and a burst of notes
   * never keeps a transcription waiting.
   */
  function kindsWithRoom(): JobKind[] {
    const slots: Record<JobKind, number> = {
      transcribe: settings.concurrency,
      notes: settings.notesConcurrency,
    };
    for (const entry of running.values()) slots[entry.kind]--;
    return (Object.keys(slots) as JobKind[]).filter((kind) => slots[kind] > 0);
  }

  /** Claims jobs until the worker is full. */
  function claim(): number {
    if (stopping || ticking) return 0;
    ticking = true;
    try {
      let claimed = 0;
      while (!stopping) {
        const kinds = kindsWithRoom();
        const job = claimNextJob(db, settings.workerId, settings.leaseMs, now(), kinds);
        if (!job) break;
        const entry: Running = {
          kind: job.kind,
          controller: new AbortController(),
          done: Promise.resolve(),
          shutdown: false,
        };
        entry.done = run(job, entry)
          .catch((error) =>
            log(`job ${job.id} could not be recorded: ${(error as Error)?.message}`),
          )
          .finally(() => {
            running.delete(job.id);
            // A slot is free, and the job may have queued its own successor (a transcript's
            // notes): take it now rather than at the next look.
            if (started) safely("poll", claim);
          });
        running.set(job.id, entry);
        claimed++;
      }
      return claimed;
    } finally {
      ticking = false;
    }
  }

  /** Takes back expired leases, then claims jobs until the worker is full. */
  function tick(): number {
    if (stopping) return 0;
    sweep();
    return claim();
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

  const coversController = new AbortController();
  /** Videos that got no cover, and when they may be tried again (this process only). */
  const coverRetryAt = new Map<string, number>();
  let filling: Promise<void> | null = null;

  /**
   * Gives covers to videos that have none yet — transcribed before covers existed, imported with
   * subtitles (no fetch), or whose cover failed the first time: the known source, else wherever
   * the platform keeps it. A round at a time; one that gets nothing waits `COVER_RETRY_MS`.
   * Never rejects: it runs unawaited beside the queue, where a rejection nobody handles would
   * take the whole worker down. A round that cannot even start (a busy database) is one log line.
   */
  function fillCovers(): Promise<void> {
    filling ??= (async () => {
      const signal = coversController.signal;
      for (const video of videosMissingCover(db, COVERS_PER_ROUND)) {
        if (stopping) return;
        if ((coverRetryAt.get(video.id) ?? 0) > now()) continue;
        coverRetryAt.set(video.id, now() + COVER_RETRY_MS);
        const dir = join(deps.paths.work, `cover-${video.id}`);
        try {
          const source = video.coverSource ?? (await deps.platforms.findCover(video, signal));
          if (!source) continue;
          const file = await deps.platforms.fetchCover(source, dir, signal);
          saveCover(db, deps.paths, video.id, file, source, now());
          coverRetryAt.delete(video.id);
        } catch (error) {
          if (signal.aborted) return;
          const code = error instanceof JobFailure ? error.code : "internal";
          log(`cover for ${video.id} not fetched: ${code}`);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    })()
      .catch((error) => {
        log(`cover round failed: ${(error as Error)?.message ?? error}`);
      })
      .finally(() => {
        filling = null;
      });
    return filling;
  }

  /** Series overviews, one at a time beside the queue (see overviews.ts). */
  const overviews = createOverviewWriter({
    db,
    platforms: deps.platforms,
    box: deps.box,
    settings,
    now,
    log,
  });

  function housekeep(): void {
    try {
      cleanUp(db, deps.paths, { now: now() });
    } catch (error) {
      log(`cleanup failed: ${(error as Error)?.message ?? error}`);
    }
  }

  /** See `stop`. `hurried` settles when the wait for running jobs is to end at once. */
  async function shutDown(drainMs: number, hurried: Promise<void>): Promise<void> {
    stopping = true;
    for (const timer of timers) clearInterval(timer);
    coversController.abort(new Error("worker stopping"));
    await filling;
    await overviews.stop();
    if (drainMs > 0 && running.size > 0) {
      log(`stopping: up to ${seconds(drainMs)} for ${running.size} running job(s) to finish`);
      let timeUp: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<void>((resolve) => {
        timeUp = setTimeout(resolve, drainMs);
      });
      const finished = Promise.all([...running.values()].map((r) => r.done));
      await Promise.race([finished, waited, hurried]);
      clearTimeout(timeUp);
    }
    // Alive until here: the leases of the jobs that were finishing were being renewed all along.
    clearInterval(heartbeat);
    halting = true;
    for (const entry of running.values()) {
      entry.shutdown = true;
      entry.controller.abort(new Error("worker stopping"));
    }
    await Promise.all([...running.values()].map((r) => r.done));
    for (const entry of following) entry.controller.abort(new Error("worker stopping"));
    await Promise.all([...following].map((r) => r.done));
  }

  return {
    tick,
    beat,
    housekeep,
    fillCovers,
    writeOverviews: overviews.round,

    start(): void {
      started = true;
      beat();
      housekeep();
      tick();
      timers.push(setInterval(() => safely("poll", claim), settings.pollEveryMs));
      timers.push(setInterval(() => safely("sweep", sweep), settings.sweepEveryMs));
      heartbeat = setInterval(() => safely("heartbeat", beat), settings.heartbeatEveryMs);
      timers.push(setInterval(housekeep, settings.cleanupEveryMs));
      void fillCovers();
      timers.push(setInterval(() => void fillCovers(), settings.coverEveryMs));
      void overviews.round();
      timers.push(setInterval(() => void overviews.round(), OVERVIEW_EVERY_MS));
    },

    /**
     * Waits for every running job to finish, and for what finished jobs left running (tests use
     * this after `tick`).
     */
    async idle(): Promise<void> {
      while (running.size > 0 || following.size > 0) {
        await Promise.all([...running.values(), ...following].map((r) => r.done));
      }
    },

    /**
     * Stops claiming at once. Running jobs get up to `drainMs` to finish on their own (a job
     * handed back starts over: it fetches again, and recognises again what was already paid
     * for); what is still running then is aborted and handed back to the queue for another
     * worker, and what finished jobs left running is called off. With no `drainMs` nothing is
     * waited for. Asking again while it waits (a second signal) ends the wait.
     */
    stop(options: { drainMs?: number } = {}): Promise<void> {
      if (stopped === null) {
        let hurry = () => {};
        const hurried = new Promise<void>((resolve) => {
          hurry = resolve;
        });
        stopped = { done: shutDown(options.drainMs ?? 0, hurried), hurry };
      } else {
        stopped.hurry();
      }
      return stopped.done;
    },
  };
}

export type Worker = ReturnType<typeof createWorker>;
