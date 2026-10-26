import { mkdirSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { JobErrorCode } from "@verbatim/contract";
import { JobFailure, type Platforms, type RecognizedSource } from "@verbatim/core";
import { type DataPaths, type Db, finishJob, newId, releaseJob, renewLease } from "@verbatim/db";

/*
 * Audio the extension points at (a short-lived signed address on a Douyin or 小鹅通 page) is
 * downloaded here, by the API itself, after the import request has been answered: the person
 * sees the video at once, in "fetching", instead of a button that stays disabled for as long as
 * the download takes.
 *
 * The queue stays the one place that knows what a video is doing. The import creates the
 * transcribe job already claimed by this process (`enqueueClaimedJob`), and this module holds
 * it like a worker would: it renews the lease while it downloads, then either hands the job to
 * the queue with the file where a worker reads it (`sources/<videoId>/`), or fails it with the
 * reason. If the API dies, the lease runs out, the queue takes the job back, and the worker that
 * claims it finds no audio and says so.
 *
 * The signed addresses are passed to the adapter and kept nowhere else: not in the database, not in
 * a log line, not in a failure (the adapter's own message is never passed on).
 */

type Failure = { code: JobErrorCode; detail: string | null };

const TIMED_OUT: Failure = { code: "timed_out", detail: "下载音频用的时间太长，已停止" };
const INTERRUPTED: Failure = {
  code: "download_failed",
  detail: "服务器正好在重启，音频没有下载完，请重新导入",
};

/** Why a download failed, in words that never come from the adapter. */
function failureOf(error: unknown): Failure {
  if (error instanceof JobFailure) {
    if (error.code === "source_unavailable")
      return { code: error.code, detail: "音频地址已失效，请刷新视频页面后再试" };
    if (error.code === "media_too_large" || error.code === "media_too_long")
      return { code: error.code, detail: "音频超过了大小或时长上限" };
    if (error.code === "source_unsupported")
      return { code: error.code, detail: "这个音频地址不受支持" };
  }
  return { code: "download_failed", detail: null };
}

export type ImportDownload = {
  /** The transcribe job, created claimed by `owner`. */
  jobId: string;
  videoId: string;
  source: RecognizedSource;
  /**
   * The signed addresses, the import's `mediaUrl` then its `backupMediaUrls`: they live in this
   * one download and nowhere else.
   */
  mediaUrls: readonly [string, ...string[]];
};

export type ImportDownloadsDeps = {
  db: Db;
  platforms: Platforms;
  paths: DataPaths;
  now?: () => number;
  /** A lease not renewed within this long is taken back by the queue (as for a worker). */
  leaseMs?: number;
  renewEveryMs?: number;
  /**
   * A download is given up after this long, backup lines included. Default 20 minutes: a 3-hour
   * 小鹅通 replay (about 3 GB of segments, sound and video together) takes about 7 minutes on its
   * slowest line, and a line that fails late leaves the next one time to finish (the adapter
   * gives each address at most 15).
   */
  timeoutMs?: number;
  /** One line for the server log: ids and codes only. */
  log?: (message: string) => void;
};

export function createImportDownloads(deps: ImportDownloadsDeps) {
  const { db, platforms, paths } = deps;
  const now = deps.now ?? Date.now;
  const leaseMs = deps.leaseMs ?? 90_000;
  const renewEveryMs = deps.renewEveryMs ?? 20_000;
  const timeoutMs = deps.timeoutMs ?? 20 * 60_000;
  const log = deps.log ?? ((message: string) => console.log(message));
  const owner = `api:${process.pid}:${newId().slice(0, 6)}`;
  /** Downloads under way, by job: how to call each off, and when it is over. */
  const running = new Map<string, { callOff: (why: Failure) => void; done: Promise<void> }>();
  let stopping = false;

  /** Nothing is recorded (or logged) for a job that is no longer this process's. */
  function fail(task: ImportDownload, failure: Failure): void {
    if (finishJob(db, task.jobId, owner, { state: "failed", ...failure }, now())) {
      log(`import ${task.jobId}: audio not downloaded (${failure.code})`);
    }
  }

  /**
   * The downloaded file goes where the worker reads a video's original, and the job goes to the
   * queue, in one step: a worker cannot claim the job before the file is there. Only while the
   * job is still this process's: a video deleted meanwhile, or a lease the queue took back,
   * leaves what is on disk alone.
   */
  function handOver(task: ImportDownload, file: string): boolean {
    return db.transaction(
      (tx) => {
        if (!releaseJob(tx, task.jobId, owner)) return false;
        const dir = join(paths.sources, task.videoId);
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        renameSync(file, join(dir, basename(file)));
        return true;
      },
      { behavior: "immediate" },
    );
  }

  async function download(
    task: ImportDownload,
    signal: AbortSignal,
    over: () => boolean,
  ): Promise<void> {
    const dir = join(paths.incoming, task.jobId);
    try {
      mkdirSync(dir, { recursive: true });
      const file = await platforms.downloadEphemeral(task.source, task.mediaUrls, dir, signal);
      if (over()) return;
      if (!handOver(task, file.path)) log(`import ${task.jobId}: no longer wanted, audio dropped`);
    } catch (error) {
      if (!over()) fail(task, failureOf(error));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Starts the download for a job this process holds, and returns at once. */
  function start(task: ImportDownload): void {
    if (stopping) {
      fail(task, INTERRUPTED);
      return;
    }
    const controller = new AbortController();
    /** Set once the job's fate is decided here, whatever the adapter still has to say. */
    let over = false;
    const end = () => {
      over = true;
      controller.abort();
    };
    const callOff = (why: Failure) => {
      if (over) return;
      fail(task, why);
      end();
    };
    const renew = setInterval(() => {
      try {
        // Gone (the video was deleted) or taken back by the queue: nothing left to download for.
        if (!over && !renewLease(db, task.jobId, owner, leaseMs, now())) end();
      } catch {
        // A busy database is transient; the next renewal, well inside the lease, tries again.
      }
    }, renewEveryMs);
    const deadline = setTimeout(() => callOff(TIMED_OUT), timeoutMs);
    const done = download(task, controller.signal, () => over)
      .catch(() => log(`import ${task.jobId}: its outcome could not be recorded`))
      .finally(() => {
        over = true;
        clearInterval(renew);
        clearTimeout(deadline);
        running.delete(task.jobId);
      });
    running.set(task.jobId, { callOff, done });
  }

  /** Settles when no download is under way. */
  async function idle(): Promise<void> {
    while (running.size > 0) await Promise.all([...running.values()].map((r) => r.done));
  }

  /**
   * The API is stopping: downloads still under way fail at once, saying why, and none starts
   * after this. Settles when they have let go of their files.
   */
  async function stop(): Promise<void> {
    stopping = true;
    for (const entry of [...running.values()]) entry.callOff(INTERRUPTED);
    await idle();
  }

  return {
    /** Whose lease an import's job is created under (`enqueueClaimedJob`), and for how long. */
    owner,
    leaseMs,
    start,
    idle,
    stop,
  };
}

export type ImportDownloads = ReturnType<typeof createImportDownloads>;
