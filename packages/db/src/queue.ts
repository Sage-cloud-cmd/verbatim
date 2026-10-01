import type { JobErrorCode } from "@verbatim/contract";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { user } from "./auth-schema";
import { newId } from "./ids";
import type { Conn, Db } from "./open";
import { jobs } from "./schema";

export type JobRow = typeof jobs.$inferSelect;
export type JobKind = JobRow["kind"];
export type JobStage = NonNullable<JobRow["stage"]>;

/** A lease this many times lost in a row means the job itself keeps killing workers. */
export const MAX_ATTEMPTS = 3;

/**
 * Queued jobs in the order workers take them: oldest first, skipping disabled accounts.
 * Queue positions shown to people come from this same query, so "第 2 位" is always the truth.
 */
function claimOrder(conn: Conn) {
  return conn
    .select({ id: jobs.id, kind: jobs.kind })
    .from(jobs)
    .innerJoin(user, eq(user.id, jobs.userId))
    .where(and(eq(jobs.state, "queued"), sql`coalesce(${user.banned}, 0) = 0`))
    .orderBy(asc(jobs.createdAt), asc(jobs.id));
}

/** 1-based place of every claimable queued job. */
export function queuePositions(conn: Conn): Map<string, number> {
  return new Map(
    claimOrder(conn)
      .all()
      .map((row, i) => [row.id, i + 1]),
  );
}

/**
 * Adds a job. Its `createdAt` is kept strictly after the video's previous job of the same kind,
 * because "the latest job" decides the video's state and ids cannot break a same-millisecond tie.
 */
export function enqueueJob(
  conn: Conn,
  job: { videoId: string; userId: string; kind: JobKind },
  now = Date.now(),
): string {
  const id = newId();
  const previous = conn
    .select({ at: sql<number | null>`max(${jobs.createdAt})` })
    .from(jobs)
    .where(and(eq(jobs.videoId, job.videoId), eq(jobs.kind, job.kind)))
    .get();
  const createdAt = Math.max(now, (previous?.at ?? 0) + 1);
  conn
    .insert(jobs)
    .values({ id, ...job, state: "queued", createdAt: new Date(createdAt) })
    .run();
  return id;
}

/** Atomically leases the next job to one worker (`BEGIN IMMEDIATE`), or returns null. */
export function claimNextJob(db: Db, workerId: string, leaseMs: number, now = Date.now()) {
  return db.transaction(
    (tx): JobRow | null => {
      const next = claimOrder(tx).limit(1).get();
      if (!next) return null;
      const claimed = tx
        .update(jobs)
        .set({
          state: "running",
          stage: next.kind === "transcribe" ? "fetching" : "generating",
          progress: 0,
          attempt: sql`${jobs.attempt} + 1`,
          leaseOwner: workerId,
          leaseExpiresAt: new Date(now + leaseMs),
          startedAt: new Date(now),
          errorCode: null,
          errorDetail: null,
          draft: null,
        })
        .where(and(eq(jobs.id, next.id), eq(jobs.state, "queued")))
        .returning()
        .get();
      return claimed ?? null;
    },
    { behavior: "immediate" },
  );
}

function held(jobId: string, workerId: string) {
  return and(eq(jobs.id, jobId), eq(jobs.state, "running"), eq(jobs.leaseOwner, workerId));
}

/** Extends the lease; false means the job is gone or someone else owns it now. */
export function renewLease(
  conn: Conn,
  jobId: string,
  workerId: string,
  leaseMs: number,
  now = Date.now(),
): boolean {
  return (
    conn
      .update(jobs)
      .set({ leaseExpiresAt: new Date(now + leaseMs) })
      .where(held(jobId, workerId))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

export function reportProgress(
  conn: Conn,
  jobId: string,
  workerId: string,
  stage: JobStage,
  progress: number,
): boolean {
  const clamped = Math.min(100, Math.max(0, Math.round(progress)));
  return (
    conn
      .update(jobs)
      .set({ stage, progress: clamped })
      .where(held(jobId, workerId))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

/** The longest draft kept, as `VideoDetail.notesDraft` allows; a runaway answer stops there. */
export const MAX_DRAFT_CHARS = 40_000;

/**
 * Stores what a running notes job has written so far; an empty draft stores nothing. Like
 * progress, only the worker holding the lease can write it.
 */
export function reportDraft(conn: Conn, jobId: string, workerId: string, draft: string): boolean {
  let kept = draft.length > MAX_DRAFT_CHARS ? draft.slice(0, MAX_DRAFT_CHARS) : draft;
  // Never end on the first half of a surrogate pair.
  const last = kept.charCodeAt(kept.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) kept = kept.slice(0, -1);
  return (
    conn
      .update(jobs)
      .set({ draft: kept === "" ? null : kept })
      .where(held(jobId, workerId))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

/** The draft of the video's notes job while one is running for this person; null otherwise. */
export function runningNotesDraft(conn: Conn, userId: string, videoId: string): string | null {
  const row = conn
    .select({ draft: jobs.draft })
    .from(jobs)
    .where(
      and(
        eq(jobs.videoId, videoId),
        eq(jobs.userId, userId),
        eq(jobs.kind, "notes"),
        eq(jobs.state, "running"),
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1)
    .get();
  return row?.draft ?? null;
}

export type JobOutcome =
  | { state: "succeeded" }
  | { state: "failed"; code: JobErrorCode; detail: string | null };

/** Ends a job the worker still holds; false when the lease was lost (the result is then dropped). */
export function finishJob(
  conn: Conn,
  jobId: string,
  workerId: string,
  outcome: JobOutcome,
  now = Date.now(),
): boolean {
  const failure =
    outcome.state === "failed"
      ? { errorCode: outcome.code, errorDetail: outcome.detail?.slice(0, 500) ?? null }
      : { progress: 100 };
  return (
    conn
      .update(jobs)
      .set({
        state: outcome.state,
        ...failure,
        draft: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: new Date(now),
      })
      .where(held(jobId, workerId))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

/** Hands a running job back to its place in the queue without using up an attempt (shutdown). */
export function releaseJob(conn: Conn, jobId: string, workerId: string): boolean {
  return (
    conn
      .update(jobs)
      .set({
        state: "queued",
        stage: null,
        progress: 0,
        draft: null,
        attempt: sql`max(${jobs.attempt} - 1, 0)`,
        leaseOwner: null,
        leaseExpiresAt: null,
      })
      .where(held(jobId, workerId))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

/**
 * Jobs whose worker stopped renewing (crash, kill, lost machine) go back to the queue in their
 * original place; after MAX_ATTEMPTS leases they fail instead of taking down worker after worker.
 */
export function requeueExpiredLeases(db: Db, now = Date.now()) {
  return db.transaction(
    (tx) => {
      const expired = and(eq(jobs.state, "running"), lt(jobs.leaseExpiresAt, new Date(now)));
      const failed = tx
        .update(jobs)
        .set({
          state: "failed",
          errorCode: "internal",
          errorDetail: `处理中断了 ${MAX_ATTEMPTS} 次，已停止重试`,
          draft: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          finishedAt: new Date(now),
        })
        .where(and(expired, sql`${jobs.attempt} >= ${MAX_ATTEMPTS}`))
        .returning({ id: jobs.id })
        .all();
      const requeued = tx
        .update(jobs)
        .set({
          state: "queued",
          stage: null,
          progress: 0,
          draft: null,
          leaseOwner: null,
          leaseExpiresAt: null,
        })
        .where(expired)
        .returning({ id: jobs.id })
        .all();
      return { requeued: requeued.length, failed: failed.length };
    },
    { behavior: "immediate" },
  );
}

/** Queued or running transcribe jobs of one person, for the per-person limit. */
export function countActiveTranscriptions(conn: Conn, userId: string): number {
  const row = conn
    .select({ n: sql<number>`count(*)` })
    .from(jobs)
    .where(
      and(
        eq(jobs.userId, userId),
        eq(jobs.kind, "transcribe"),
        inArray(jobs.state, ["queued", "running"]),
      ),
    )
    .get();
  return row?.n ?? 0;
}

/** The newest job of a kind for each video. */
export function latestJobs(conn: Conn, videoIds: readonly string[], kind: JobKind) {
  const latest = new Map<string, JobRow>();
  if (videoIds.length === 0) return latest;
  const rows = conn
    .select()
    .from(jobs)
    .where(and(inArray(jobs.videoId, [...videoIds]), eq(jobs.kind, kind)))
    .orderBy(asc(jobs.createdAt), asc(jobs.id))
    .all();
  for (const row of rows) latest.set(row.videoId, row);
  return latest;
}

export function isActive(job: JobRow | undefined): boolean {
  return job?.state === "queued" || job?.state === "running";
}

export function findJob(conn: Conn, jobId: string): JobRow | undefined {
  return conn.select().from(jobs).where(eq(jobs.id, jobId)).get();
}

/** Running jobs held by one worker, e.g. to check which scratch directories are still in use. */
export function jobsHeldBy(conn: Conn, workerId: string): JobRow[] {
  return conn
    .select()
    .from(jobs)
    .where(and(eq(jobs.state, "running"), eq(jobs.leaseOwner, workerId)))
    .all();
}
