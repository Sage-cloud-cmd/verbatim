import { and, desc, eq, gt, gte, isNotNull, sql } from "drizzle-orm";
import type { Conn } from "./open";
import { jobs, transcripts, uploadLinks, uploads, videos } from "./schema";

// Read-only looks at work in progress, for callers that hold on for it (the MCP tools): how long
// a job has been going, how fast comparable ones went, whether a file is on its way through an
// upload link. Nothing here writes.

/** Where a video's latest transcribe job stands in time. */
export type JobClock = {
  /** Since the job was queued, whatever happened to it since. */
  queuedMs: number;
  /** Since a worker last took it; null while it waits in the queue. */
  runningMs: number | null;
};

/**
 * The clock of the video's latest transcribe job while it is queued or running; null when there
 * is none, or it has ended. Scoped by owner like every lookup.
 */
export function transcribeJobClock(
  conn: Conn,
  userId: string,
  videoId: string,
  now = Date.now(),
): JobClock | null {
  const job = conn
    .select({ state: jobs.state, createdAt: jobs.createdAt, startedAt: jobs.startedAt })
    .from(jobs)
    .where(and(eq(jobs.videoId, videoId), eq(jobs.userId, userId), eq(jobs.kind, "transcribe")))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(1)
    .get();
  if (!job || (job.state !== "queued" && job.state !== "running")) return null;
  return {
    queuedMs: Math.max(0, now - job.createdAt.getTime()),
    runningMs:
      job.state === "running" && job.startedAt ? Math.max(0, now - job.startedAt.getTime()) : null,
  };
}

/**
 * How long ago the video's latest transcribe job was queued, when it is not the video's first:
 * a retry, or a failed video whose link was submitted again. Null for a first job, or none.
 */
export function transcribeRequeuedMs(
  conn: Conn,
  userId: string,
  videoId: string,
  now = Date.now(),
): number | null {
  const [latest, earlier] = conn
    .select({ createdAt: jobs.createdAt })
    .from(jobs)
    .where(and(eq(jobs.videoId, videoId), eq(jobs.userId, userId), eq(jobs.kind, "transcribe")))
    .orderBy(desc(jobs.createdAt), desc(jobs.id))
    .limit(2)
    .all();
  return latest && earlier ? Math.max(0, now - latest.createdAt.getTime()) : null;
}

/** One finished speech recognition: how long the audio was, and how long the job ran for it. */
export type TranscriptionRun = { durationMs: number; elapsedMs: number };

/**
 * The latest transcribe jobs that ended in a speech-recognition transcript of a video at least
 * `minDurationMs` long, newest first: from being taken by a worker to the text being stored.
 * One person's, or everyone's when `userId` is null. Only lengths and times leave this function,
 * never whose or which video they were.
 */
export function recentTranscriptionRuns(
  conn: Conn,
  query: { userId: string | null; minDurationMs: number; limit: number },
): TranscriptionRun[] {
  return conn
    .select({
      durationMs: sql<number>`${videos.durationMs}`,
      elapsedMs: sql<number>`${jobs.finishedAt} - ${jobs.startedAt}`,
    })
    .from(jobs)
    .innerJoin(videos, eq(videos.id, jobs.videoId))
    .innerJoin(transcripts, eq(transcripts.videoId, jobs.videoId))
    .where(
      and(
        eq(jobs.kind, "transcribe"),
        eq(jobs.state, "succeeded"),
        query.userId === null ? undefined : eq(jobs.userId, query.userId),
        eq(transcripts.origin, "asr"),
        gt(videos.durationMs, 0),
        gte(videos.durationMs, Math.ceil(query.minDurationMs)),
        isNotNull(jobs.startedAt),
        sql`${jobs.finishedAt} > ${jobs.startedAt}`,
      ),
    )
    .orderBy(desc(jobs.finishedAt), desc(jobs.id))
    .limit(query.limit)
    .all();
}

/**
 * How long ago the page behind an upload link started sending its file. Null before it has
 * started, and again once the upload has become a video (or was cleared away): the upload's row
 * is there only while the file is on its way. Scoped by the link's owner.
 */
export function uploadLinkTransferMs(
  conn: Conn,
  userId: string,
  linkId: string,
  now = Date.now(),
): number | null {
  const row = conn
    .select({ createdAt: uploads.createdAt })
    .from(uploadLinks)
    .innerJoin(uploads, eq(uploads.id, uploadLinks.uploadId))
    .where(and(eq(uploadLinks.id, linkId), eq(uploadLinks.userId, userId)))
    .get();
  return row ? Math.max(0, now - row.createdAt.getTime()) : null;
}
