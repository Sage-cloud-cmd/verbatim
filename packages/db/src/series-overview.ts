import type { JobErrorCode } from "@verbatim/contract";
import { and, asc, eq, isNotNull, lt, ne, sql } from "drizzle-orm";
import { user } from "./auth-schema";
import type { Conn, Db } from "./open";
import { jobs, notes, series, videos } from "./schema";
import type { SeriesRow } from "./series";

/**
 * A `overviewWantedAt` before this (1970-01-02) means "write it now": someone asked for it, and
 * it does not wait for the series to be quiet.
 */
export const OVERVIEW_NOW_BEFORE_MS = 86_400_000;
/** A series whose notes last changed this long ago, with nothing of it queued or running, is quiet. */
export const OVERVIEW_QUIET_MS = 2 * 60_000;

/** A series taken to have its overview written, and the wish it is answering. */
export type OverviewClaim = { row: SeriesRow; wantedAt: number };

/**
 * Due: wanted, not being written, and either asked for now, or wanted for `OVERVIEW_QUIET_MS`
 * with none of its parts' transcriptions or notes queued or running. Disabled accounts wait.
 * Wanted longest ago first, so "now" goes first.
 */
function nextDue(conn: Conn, now: number): { id: string } | undefined {
  const busy = sql`EXISTS (
    SELECT 1 FROM ${jobs} JOIN ${videos} ON ${videos.id} = ${jobs.videoId}
    WHERE ${videos.seriesId} = ${series.id} AND ${jobs.state} IN ('queued', 'running')
  )`;
  const banned = sql`coalesce((SELECT ${user.banned} FROM ${user} WHERE ${user.id} = ${series.userId}), 0) = 0`;
  return conn
    .select({ id: series.id })
    .from(series)
    .where(
      and(
        isNotNull(series.overviewWantedAt),
        ne(series.overviewState, "running"),
        sql`(${series.overviewWantedAt} < ${OVERVIEW_NOW_BEFORE_MS} OR (${series.overviewWantedAt} <= ${now - OVERVIEW_QUIET_MS} AND NOT ${busy}))`,
        banned,
      ),
    )
    .orderBy(asc(series.overviewWantedAt), asc(series.id))
    .limit(1)
    .get();
}

/**
 * Leases the next series whose overview is due to `owner` (`BEGIN IMMEDIATE`), or returns null.
 * Nothing due is seen with a plain read first, without taking the write lock.
 */
export function claimSeriesOverview(
  db: Db,
  owner: string,
  leaseMs: number,
  now = Date.now(),
): OverviewClaim | null {
  if (!nextDue(db, now)) return null;
  return db.transaction(
    (tx): OverviewClaim | null => {
      const next = nextDue(tx, now);
      if (!next) return null;
      const row = tx
        .update(series)
        .set({
          overviewState: "running",
          overviewLeaseOwner: owner,
          overviewLeaseExpiresAt: new Date(now + leaseMs),
          overviewErrorCode: null,
          overviewErrorDetail: null,
        })
        .where(and(eq(series.id, next.id), ne(series.overviewState, "running")))
        .returning()
        .get();
      const wantedAt = row?.overviewWantedAt?.getTime();
      return row && wantedAt !== undefined ? { row, wantedAt } : null;
    },
    { behavior: "immediate" },
  );
}

function held(id: string, owner: string) {
  return and(
    eq(series.id, id),
    eq(series.overviewState, "running"),
    eq(series.overviewLeaseOwner, owner),
  );
}

/** Extends the lease; false means the series is gone or someone else is writing it now. */
export function renewSeriesOverviewLease(
  conn: Conn,
  id: string,
  owner: string,
  leaseMs: number,
  now = Date.now(),
): boolean {
  return (
    conn
      .update(series)
      .set({ overviewLeaseExpiresAt: new Date(now + leaseMs) })
      .where(held(id, owner))
      .returning({ id: series.id })
      .all().length === 1
  );
}

/** The wish is answered only if nothing changed while it was being written. */
function answered(claim: OverviewClaim) {
  return sql`CASE WHEN ${series.overviewWantedAt} = ${claim.wantedAt} THEN NULL ELSE ${series.overviewWantedAt} END`;
}

/**
 * Stores the overview written for `claim`, with the notes it was written from (`sources`:
 * `{ videoId: notesRevision }`). False when the lease was lost; nothing is stored then.
 */
export function saveSeriesOverview(
  conn: Conn,
  claim: OverviewClaim,
  owner: string,
  written: { markdown: string; model: string; sources: Record<string, number> },
  now = Date.now(),
): boolean {
  return (
    conn
      .update(series)
      .set({
        overviewMarkdown: written.markdown,
        overviewModel: written.model,
        overviewAt: new Date(now),
        overviewSources: JSON.stringify(written.sources),
        overviewWantedAt: answered(claim),
        overviewState: "idle",
        overviewErrorCode: null,
        overviewErrorDetail: null,
        overviewLeaseOwner: null,
        overviewLeaseExpiresAt: null,
      })
      .where(held(claim.row.id, owner))
      .returning({ id: series.id })
      .all().length === 1
  );
}

/**
 * Records why the overview could not be written. The overview it had stays. It is not tried again
 * until a part's notes change or someone asks (a new wish); one made meanwhile still stands.
 */
export function failSeriesOverview(
  conn: Conn,
  claim: OverviewClaim,
  owner: string,
  failure: { code: JobErrorCode; detail: string | null },
): boolean {
  return (
    conn
      .update(series)
      .set({
        overviewState: "failed",
        overviewErrorCode: failure.code,
        overviewErrorDetail: failure.detail?.slice(0, 500) ?? null,
        overviewWantedAt: answered(claim),
        overviewLeaseOwner: null,
        overviewLeaseExpiresAt: null,
      })
      .where(held(claim.row.id, owner))
      .returning({ id: series.id })
      .all().length === 1
  );
}

/**
 * Gives the series back unwritten (a worker shutting down, or nothing to write from): no longer
 * running, the wish as it is. `settled` drops the wish too, when it was answered by finding
 * nothing to do.
 */
export function releaseSeriesOverview(
  conn: Conn,
  claim: OverviewClaim,
  owner: string,
  settled = false,
): boolean {
  return (
    conn
      .update(series)
      .set({
        overviewState: "idle",
        overviewLeaseOwner: null,
        overviewLeaseExpiresAt: null,
        ...(settled ? { overviewWantedAt: answered(claim) } : {}),
      })
      .where(held(claim.row.id, owner))
      .returning({ id: series.id })
      .all().length === 1
  );
}

/** Overviews whose writer stopped renewing go back to waiting, wish kept, to be written again. */
export function requeueExpiredSeriesOverviews(conn: Conn, now = Date.now()): number {
  return conn
    .update(series)
    .set({ overviewState: "idle", overviewLeaseOwner: null, overviewLeaseExpiresAt: null })
    .where(
      and(eq(series.overviewState, "running"), lt(series.overviewLeaseExpiresAt, new Date(now))),
    )
    .returning({ id: series.id })
    .all().length;
}

/** A part as the overview is written from it. */
export type OverviewPart = {
  videoId: string;
  index: number;
  title: string;
  notes: string;
  revision: number;
};

/**
 * The series' parts that have notes, with their notes as they are now, in series order. Only the
 * series owner's videos count.
 */
export function seriesOverviewParts(
  conn: Conn,
  row: Pick<SeriesRow, "id" | "userId">,
): OverviewPart[] {
  return conn
    .select({
      videoId: videos.id,
      index: videos.seriesIndex,
      title: videos.title,
      notes: notes.markdown,
      revision: notes.revision,
    })
    .from(videos)
    .innerJoin(notes, eq(notes.videoId, videos.id))
    .where(and(eq(videos.seriesId, row.id), eq(videos.userId, row.userId)))
    .orderBy(asc(videos.seriesIndex), asc(videos.createdAt), asc(videos.id))
    .all()
    .filter((part) => part.notes.trim() !== "")
    .map((part, i) => ({ ...part, index: part.index ?? i + 1 }));
}
