import type { Segment, SegmentInput, TranscriptOrigin } from "@verbatim/contract";
import { and, asc, eq, gt, gte, lt, sql } from "drizzle-orm";
import type { Conn } from "./open";
import { hasLlm } from "./providers";
import { enqueueJob, isActive, latestJobs } from "./queue";
import { notes, segments, transcripts } from "./schema";

export type TranscriptRow = typeof transcripts.$inferSelect;

export function findTranscript(conn: Conn, videoId: string): TranscriptRow | undefined {
  return conn.select().from(transcripts).where(eq(transcripts.videoId, videoId)).get();
}

// Six bound values per row; stay well under SQLite's limit on bound parameters per statement.
const INSERT_BATCH = 1_000;

/** Replaces a video's segments and bumps the transcript revision. Returns the new revision. */
export function saveTranscript(
  conn: Conn,
  videoId: string,
  input: {
    origin: TranscriptOrigin;
    engine: string | null;
    language: string | null;
    segments: readonly SegmentInput[];
  },
  now = Date.now(),
): number {
  const existing = findTranscript(conn, videoId);
  const revision = (existing?.revision ?? 0) + 1;
  conn.delete(segments).where(eq(segments.videoId, videoId)).run();
  const rows = input.segments.map((s, idx) => ({
    videoId,
    idx,
    startMs: Math.round(s.startMs),
    endMs: Math.round(s.endMs),
    text: s.text,
    speaker: s.speaker ?? null,
  }));
  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    conn
      .insert(segments)
      .values(rows.slice(i, i + INSERT_BATCH))
      .run();
  }
  const row = {
    origin: input.origin,
    engine: input.engine,
    language: input.language,
    revision,
    segmentCount: rows.length,
    updatedAt: new Date(now),
  };
  conn
    .insert(transcripts)
    .values({ videoId, createdAt: new Date(now), ...row })
    .onConflictDoUpdate({ target: transcripts.videoId, set: row })
    .run();
  return revision;
}

/**
 * Stores a finished transcript and, when the owner has an LLM configured, queues notes for it.
 * Notes a person has edited are never regenerated automatically: they are only marked stale
 * (their `transcriptRevision` no longer matches). Call inside a transaction.
 */
export function recordTranscript(
  conn: Conn,
  video: { id: string; userId: string },
  input: Parameters<typeof saveTranscript>[2],
  now = Date.now(),
): { revision: number; notesQueued: boolean } {
  const revision = saveTranscript(conn, video.id, input, now);
  const current = conn
    .select({ edited: notes.edited })
    .from(notes)
    .where(eq(notes.videoId, video.id))
    .get();
  const pending = isActive(latestJobs(conn, [video.id], "notes").get(video.id));
  const queue = hasLlm(conn, video.userId) && !current?.edited && !pending;
  if (queue) enqueueJob(conn, { videoId: video.id, userId: video.userId, kind: "notes" }, now);
  return { revision, notesQueued: queue };
}

function toSegment(row: typeof segments.$inferSelect): Segment {
  const segment: Segment = {
    index: row.idx,
    startMs: row.startMs,
    endMs: row.endMs,
    text: row.text,
  };
  if (row.speaker !== null) segment.speaker = row.speaker;
  return segment;
}

/** One page of segments in order, optionally limited to those overlapping [fromMs, toMs). */
export function readSegments(
  conn: Conn,
  videoId: string,
  query: { fromIdx: number; fromMs?: number | undefined; toMs?: number | undefined; limit: number },
): Segment[] {
  return conn
    .select()
    .from(segments)
    .where(
      and(
        eq(segments.videoId, videoId),
        gte(segments.idx, query.fromIdx),
        query.fromMs === undefined ? undefined : gt(segments.endMs, query.fromMs),
        query.toMs === undefined ? undefined : lt(segments.startMs, query.toMs),
      ),
    )
    .orderBy(asc(segments.idx))
    .limit(query.limit)
    .all()
    .map(toSegment);
}

export function allSegments(conn: Conn, videoId: string): Segment[] {
  return conn
    .select()
    .from(segments)
    .where(eq(segments.videoId, videoId))
    .orderBy(asc(segments.idx))
    .all()
    .map(toSegment);
}

export function segmentCount(conn: Conn, videoId: string): number {
  return (
    conn
      .select({ n: sql<number>`count(*)` })
      .from(segments)
      .where(eq(segments.videoId, videoId))
      .get()?.n ?? 0
  );
}
