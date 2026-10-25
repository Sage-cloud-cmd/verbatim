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
 * Queued jobs in the order workers take them, skipping disabled accounts; of `kinds` only, when
 * given, and the first `limit` only, when given.
 *
 * Fair across people: each person's queued jobs (of a kind) fill turns 1, 2, 3, … of that person,
 * and turn k of a person comes at round k plus the jobs of that kind they already have running.
 * The lowest round goes first; within a round, people go in the order of their k-th oldest job.
 * One person's forty-five queued lessons therefore take every other turn at most: a friend with
 * one video waits behind the first lesson of each person, not behind all of them, and a person
 * with jobs running yields to one with none.
 *
 * Within one person's own turns, what they asked for one at a time (`priority` 0) goes before the
 * lessons of a course sent in bulk (1), oldest first within each: a video sent after a 45-lesson
 * course is not 45th. Which of a person's jobs fills a turn never moves the turns themselves, so
 * nobody else waits a moment longer or shorter because of it.
 *
 * Queue positions shown to people come from this same query, so "第 2 位" is always the truth.
 */
function claimOrder(
  conn: Conn,
  kinds?: readonly JobKind[],
  limit?: number,
): { id: string; kind: JobKind }[] {
  const ofKinds = kinds
    ? sql`AND j.kind IN (${sql.join(
        kinds.map((kind) => sql`${kind}`),
        sql`, `,
      )})`
    : sql``;
  // `by_age`: a person's queued jobs numbered oldest first; the person's turns stand in the
  // rounds where these would stand. `turn`: the same jobs numbered in the order they go, priority
  // first. The job numbered k by `turn` takes the place of the one numbered k by `by_age` (`slot`).
  return conn.all<{ id: string; kind: JobKind }>(sql`
    WITH waiting AS (
      SELECT j.id, j.kind, j.user_id, j.created_at,
        row_number() OVER (PARTITION BY j.user_id, j.kind ORDER BY j.created_at, j.id) AS by_age,
        row_number() OVER (
          PARTITION BY j.user_id, j.kind ORDER BY j.priority, j.created_at, j.id
        ) AS turn
      FROM ${jobs} AS j JOIN ${user} AS u ON u.id = j.user_id
      WHERE j.state = 'queued' AND coalesce(u.banned, 0) = 0 ${ofKinds}
    )
    SELECT w.id, w.kind FROM waiting AS w
    JOIN waiting AS slot ON slot.user_id = w.user_id AND slot.kind = w.kind AND slot.by_age = w.turn
    ORDER BY (
      SELECT count(*) FROM ${jobs} AS running
      WHERE running.user_id = w.user_id AND running.kind = w.kind AND running.state = 'running'
    ) + w.turn, slot.created_at, slot.id
    ${limit === undefined ? sql`` : sql`LIMIT ${limit}`}`);
}

/**
 * 1-based place of every claimable queued transcription, among transcriptions: they wait for a
 * slot of their own kind, which a notes job never takes.
 */
export function queuePositions(conn: Conn): Map<string, number> {
  return new Map(claimOrder(conn, ["transcribe"]).map((row, i) => [row.id, i + 1]));
}

type NewJob = {
  videoId: string;
  userId: string;
  kind: JobKind;
  /** 1 for a lesson of a course sent in bulk (`transcribePriority`); 0 otherwise, the default. */
  priority?: 0 | 1;
};

/**
 * A new job's `createdAt`: kept strictly after the video's previous job of the same kind, because
 * "the latest job" decides the video's state and ids cannot break a same-millisecond tie.
 */
function createdAfterPrevious(conn: Conn, job: NewJob, now: number): Date {
  const previous = conn
    .select({ at: sql<number | null>`max(${jobs.createdAt})` })
    .from(jobs)
    .where(and(eq(jobs.videoId, job.videoId), eq(jobs.kind, job.kind)))
    .get();
  return new Date(Math.max(now, (previous?.at ?? 0) + 1));
}

/** The stage a job of this kind starts in when someone takes it. */
function firstStage(kind: JobKind): JobStage {
  return kind === "transcribe" ? "fetching" : "generating";
}

/** Adds a job to the queue. */
export function enqueueJob(conn: Conn, job: NewJob, now = Date.now()): string {
  const id = newId();
  conn
    .insert(jobs)
    .values({ id, ...job, state: "queued", createdAt: createdAfterPrevious(conn, job, now) })
    .run();
  return id;
}

/**
 * Adds a job that `owner` is already working on, as if it had been queued and claimed in one
 * step: for work that starts the moment it is asked for, like the API downloading the audio an
 * extension pointed at. It lives by the same lease as any claimed job: `owner` renews it, then
 * finishes it or hands it back to the queue (`releaseJob`) for a worker to carry on; if `owner`
 * dies, the lease runs out and the queue takes the job back.
 */
export function enqueueClaimedJob(
  conn: Conn,
  job: NewJob,
  owner: string,
  leaseMs: number,
  now = Date.now(),
): string {
  const id = newId();
  conn
    .insert(jobs)
    .values({
      id,
      ...job,
      state: "running",
      stage: firstStage(job.kind),
      attempt: 1,
      leaseOwner: owner,
      leaseExpiresAt: new Date(now + leaseMs),
      createdAt: createdAfterPrevious(conn, job, now),
      startedAt: new Date(now),
    })
    .run();
  return id;
}

/**
 * Atomically leases the next job to one worker (`BEGIN IMMEDIATE`), or returns null. An empty
 * queue is seen with a plain read first, so a worker that looks twice a second does not take the
 * database's write lock twice a second for nothing. `kinds` narrows it to the kinds the worker
 * has room for: the next job of any of them, in `claimOrder`.
 */
export function claimNextJob(
  db: Db,
  workerId: string,
  leaseMs: number,
  now = Date.now(),
  kinds?: readonly JobKind[],
) {
  if (kinds?.length === 0 || claimOrder(db, kinds, 1).length === 0) return null;
  return db.transaction(
    (tx): JobRow | null => {
      const [next] = claimOrder(tx, kinds, 1);
      if (!next) return null;
      const claimed = tx
        .update(jobs)
        .set({
          state: "running",
          stage: firstStage(next.kind),
          progress: 0,
          attempt: sql`${jobs.attempt} + 1`,
          leaseOwner: workerId,
          leaseExpiresAt: new Date(now + leaseMs),
          startedAt: new Date(now),
          errorCode: null,
          errorDetail: null,
          draft: null,
          thinking: null,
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

/**
 * The longest draft or thinking kept, as `VideoDetail.notesDraft` and `notesThinking` allow: a
 * runaway draft stops there, and long thinking keeps its latest part.
 */
export const MAX_LIVE_CHARS = 40_000;

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The first `MAX_LIVE_CHARS`, never ending on half an emoji; null for nothing. */
function head(text: string): string | null {
  if (text.length <= MAX_LIVE_CHARS) return text === "" ? null : text;
  const cut = text.slice(0, MAX_LIVE_CHARS);
  return isHighSurrogate(cut.charCodeAt(cut.length - 1)) ? cut.slice(0, -1) : cut;
}

/** The last `MAX_LIVE_CHARS`, never starting on half an emoji; null for nothing. */
function tail(text: string): string | null {
  if (text.length <= MAX_LIVE_CHARS) return text === "" ? null : text;
  const cut = text.slice(-MAX_LIVE_CHARS);
  return isLowSurrogate(cut.charCodeAt(0)) ? cut.slice(1) : cut;
}

/** What a running notes job shows while it works: the notes written so far and the thinking. */
export type NotesLive = { draft: string | null; thinking: string | null };

/**
 * Stores what a running notes job has written and thought so far, in one write; empty text stores
 * nothing. Like progress, only the worker holding the lease can write it.
 */
export function reportLive(
  conn: Conn,
  jobId: string,
  workerId: string,
  live: { draft: string; thinking: string },
): boolean {
  return (
    conn
      .update(jobs)
      .set({ draft: head(live.draft), thinking: tail(live.thinking) })
      .where(held(jobId, workerId))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

/** The draft and thinking of the video's notes job while one is running for this person. */
export function runningNotesLive(conn: Conn, userId: string, videoId: string): NotesLive {
  const row = conn
    .select({ draft: jobs.draft, thinking: jobs.thinking })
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
  return { draft: row?.draft ?? null, thinking: row?.thinking ?? null };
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
        thinking: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: new Date(now),
      })
      .where(held(jobId, workerId))
      .returning({ id: jobs.id })
      .all().length === 1
  );
}

/**
 * Hands a running job back to its place in the queue without using up an attempt: a worker that
 * is shutting down, or the API passing on a job it started (`enqueueClaimedJob`).
 */
export function releaseJob(conn: Conn, jobId: string, workerId: string): boolean {
  return (
    conn
      .update(jobs)
      .set({
        state: "queued",
        stage: null,
        progress: 0,
        draft: null,
        thinking: null,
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
          thinking: null,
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
          thinking: null,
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
