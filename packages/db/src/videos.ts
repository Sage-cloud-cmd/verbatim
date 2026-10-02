import type { VideoStatusInput } from "@verbatim/core";
import { and, desc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { Conn } from "./open";
import { hasLlm } from "./providers";
import { type JobRow, latestJobs, queuePositions } from "./queue";
import { notes, transcripts, videos } from "./schema";

export type VideoRow = typeof videos.$inferSelect;

/** Every lookup is scoped by owner: another person's id finds nothing, exactly like a missing one. */
export function findVideo(conn: Conn, userId: string, id: string): VideoRow | undefined {
  return conn
    .select()
    .from(videos)
    .where(and(eq(videos.userId, userId), eq(videos.id, id)))
    .get();
}

export function findVideoBySource(conn: Conn, userId: string, sourceKey: string) {
  return conn
    .select()
    .from(videos)
    .where(and(eq(videos.userId, userId), eq(videos.sourceKey, sourceKey)))
    .get();
}

/** Internal lookup for the worker, which acts on jobs rather than on a person's request. */
export function videoById(conn: Conn, id: string): VideoRow | undefined {
  return conn.select().from(videos).where(eq(videos.id, id)).get();
}

/**
 * Videos, everyone's, still without a cover that one could be fetched for: a known cover source,
 * or a platform that keeps covers (Bilibili, YouTube). Newest first.
 */
export function videosMissingCover(conn: Conn, limit: number): VideoRow[] {
  return conn
    .select()
    .from(videos)
    .where(
      and(
        isNull(videos.coverAt),
        or(isNotNull(videos.coverSource), inArray(videos.platform, ["bilibili", "youtube"])),
      ),
    )
    .orderBy(desc(videos.createdAt))
    .limit(limit)
    .all();
}

export function insertVideo(conn: Conn, row: typeof videos.$inferInsert): VideoRow {
  return conn.insert(videos).values(row).returning().get();
}

export function updateVideo(
  conn: Conn,
  id: string,
  set: Partial<
    Pick<
      VideoRow,
      "title" | "titleEdited" | "language" | "durationMs" | "coverSource" | "coverAt" | "updatedAt"
    >
  >,
): void {
  conn.update(videos).set(set).where(eq(videos.id, id)).run();
}

export function deleteVideo(conn: Conn, userId: string, id: string): boolean {
  return (
    conn
      .delete(videos)
      .where(and(eq(videos.userId, userId), eq(videos.id, id)))
      .returning({ id: videos.id })
      .all().length === 1
  );
}

export type VideoCursor = { createdAt: number; id: string };

export function encodeVideoCursor(video: VideoRow): string {
  return Buffer.from(`${video.createdAt.getTime()}:${video.id}`).toString("base64url");
}

export function decodeVideoCursor(cursor: string): VideoCursor | null {
  const [createdAt, id] = Buffer.from(cursor, "base64url").toString("utf8").split(":");
  const ms = Number(createdAt);
  return Number.isSafeInteger(ms) && id ? { createdAt: ms, id } : null;
}

/** Newest first; the cursor is the last row of the previous page. */
export function listVideoRows(
  conn: Conn,
  userId: string,
  cursor: VideoCursor | null,
  limit: number,
): VideoRow[] {
  const after = cursor
    ? or(
        lt(videos.createdAt, new Date(cursor.createdAt)),
        and(eq(videos.createdAt, new Date(cursor.createdAt)), lt(videos.id, cursor.id)),
      )
    : undefined;
  return conn
    .select()
    .from(videos)
    .where(and(eq(videos.userId, userId), after))
    .orderBy(desc(videos.createdAt), desc(videos.id))
    .limit(limit)
    .all();
}

function snapshot(job: JobRow | undefined) {
  if (!job) return null;
  return {
    state: job.state,
    stage: job.stage,
    progress: job.progress,
    errorCode: job.errorCode,
    errorDetail: job.errorDetail,
    finishedAt: job.finishedAt?.getTime() ?? null,
  };
}

/** Everything the status rules in core need, for a batch of one person's videos. */
export function loadStatusInputs(
  conn: Conn,
  userId: string,
  videoIds: readonly string[],
): Map<string, VideoStatusInput> {
  const ids = [...videoIds];
  const result = new Map<string, VideoStatusInput>();
  if (ids.length === 0) return result;
  const transcribeJobs = latestJobs(conn, ids, "transcribe");
  const notesJobs = latestJobs(conn, ids, "notes");
  const positions = queuePositions(conn);
  const transcriptRows = new Map(
    conn
      .select({
        videoId: transcripts.videoId,
        revision: transcripts.revision,
        updatedAt: transcripts.updatedAt,
      })
      .from(transcripts)
      .where(inArray(transcripts.videoId, ids))
      .all()
      .map((t) => [t.videoId, t]),
  );
  const notesRows = new Map(
    conn
      .select({
        videoId: notes.videoId,
        edited: notes.edited,
        transcriptRevision: notes.transcriptRevision,
        updatedAt: notes.updatedAt,
      })
      .from(notes)
      .where(inArray(notes.videoId, ids))
      .all()
      .map((n) => [n.videoId, n]),
  );
  const llm = hasLlm(conn, userId);
  for (const id of ids) {
    const transcribeJob = transcribeJobs.get(id);
    const transcript = transcriptRows.get(id);
    const note = notesRows.get(id);
    result.set(id, {
      transcribeJob: snapshot(transcribeJob),
      queuePosition: transcribeJob ? (positions.get(transcribeJob.id) ?? null) : null,
      transcript: transcript
        ? { revision: transcript.revision, updatedAt: transcript.updatedAt.getTime() }
        : null,
      notesJob: snapshot(notesJobs.get(id)),
      notes: note
        ? {
            edited: note.edited,
            transcriptRevision: note.transcriptRevision,
            updatedAt: note.updatedAt.getTime(),
          }
        : null,
      hasLlm: llm,
    });
  }
  return result;
}

export function videoIdsOf(conn: Conn, userId: string): string[] {
  return conn
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.userId, userId))
    .all()
    .map((v) => v.id);
}
