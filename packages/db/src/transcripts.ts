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

/**
 * How long a transcript's "speakers are still being told apart" is believed: a little longer than
 * the pass may take. Past it the worker that owed the answer is taken for dead.
 */
export const SPEAKERS_PENDING_MS = 35 * 60_000;

/** Whether voices are still being told apart for this transcript (see `Recognized.speakers`). */
export function speakersPending(row: TranscriptRow, now = Date.now()): boolean {
  const since = row.speakersPendingAt?.getTime() ?? null;
  return since !== null && now - since < SPEAKERS_PENDING_MS;
}

/** Most gaps a transcript keeps, as many as the contract lets it show. */
export const MAX_GAPS = 200;

type Span = { startMs: number; endMs: number };

/**
 * `gaps` as the column keeps them: `[[startMs, endMs], …]` in order, null when nothing is
 * missing. Past `MAX_GAPS`, the two nearest are joined until they fit: a reader then sees a
 * longer stretch marked missing, never a missing stretch unmarked.
 */
export function gapsColumn(gaps: readonly Span[] | null | undefined): string | null {
  if (!gaps || gaps.length === 0) return null;
  const spans = gaps
    .map((gap): [number, number] => [Math.round(gap.startMs), Math.round(gap.endMs)])
    .sort((a, b) => a[0] - b[0]);
  while (spans.length > MAX_GAPS) {
    let nearest = 1;
    for (let i = 2; i < spans.length; i++) {
      const apart = (spans[i]?.[0] ?? 0) - (spans[i - 1]?.[1] ?? 0);
      if (apart < (spans[nearest]?.[0] ?? 0) - (spans[nearest - 1]?.[1] ?? 0)) nearest = i;
    }
    const [before, after] = [spans[nearest - 1], spans[nearest]];
    if (before && after) before[1] = Math.max(before[1], after[1]);
    spans.splice(nearest, 1);
  }
  return JSON.stringify(spans);
}

/** The gaps a stored transcript keeps (see `gapsColumn`); empty when nothing is missing. */
export function transcriptGaps(row: Pick<TranscriptRow, "gaps">): Span[] {
  if (row.gaps === null) return [];
  try {
    const parsed: unknown = JSON.parse(row.gaps);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((pair) =>
      Array.isArray(pair) && typeof pair[0] === "number" && typeof pair[1] === "number"
        ? [{ startMs: pair[0], endMs: pair[1] }]
        : [],
    );
  } catch {
    return [];
  }
}

/**
 * Replaces a video's segments and bumps the transcript revision. Returns the new revision.
 * `speakersPending` marks the text as stored ahead of its speakers; any other save clears that.
 */
export function saveTranscript(
  conn: Conn,
  videoId: string,
  input: {
    origin: TranscriptOrigin;
    engine: string | null;
    /** Why the primary recognizer was left for the backup; absent or null when it was not. */
    backupBecause?: string | null;
    /** Stretches with sound but no text (see `Recognized.gaps`); absent or null when none. */
    gaps?: readonly Span[] | null;
    /**
     * Why voices were not told apart although they were asked for (see
     * `Recognized.speakersMissing`); absent or null when they were, or still may be.
     */
    speakersMissing?: string | null;
    language: string | null;
    segments: readonly SegmentInput[];
    speakersPending?: boolean;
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
    backupBecause: input.backupBecause ?? null,
    gaps: gapsColumn(input.gaps),
    speakersMissing: input.speakersMissing ?? null,
    language: input.language,
    revision,
    segmentCount: rows.length,
    speakersPendingAt: input.speakersPending ? new Date(now) : null,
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

/**
 * The speakers that were owed for `revision` have settled without changing the text (one voice,
 * or the pass came to nothing): `speakersMissing` is why, in plain words. False when the
 * transcript has moved on since, which is then left alone.
 */
export function settleSpeakers(
  conn: Conn,
  videoId: string,
  revision: number,
  speakersMissing: string | null = null,
): boolean {
  return (
    conn
      .update(transcripts)
      .set({ speakersPendingAt: null, speakersMissing })
      .where(and(eq(transcripts.videoId, videoId), eq(transcripts.revision, revision)))
      .returning({ videoId: transcripts.videoId })
      .all().length === 1
  );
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
