import { and, eq, sql } from "drizzle-orm";
import type { Conn } from "./open";
import { notes } from "./schema";

export type NotesRow = typeof notes.$inferSelect;

export function findNotes(conn: Conn, videoId: string): NotesRow | undefined {
  return conn.select().from(notes).where(eq(notes.videoId, videoId)).get();
}

/**
 * A person's edit, applied only if nobody saved since `baseRevision` (optimistic lock).
 * Returns the saved row, or null when the revision moved on.
 */
export function editNotes(
  conn: Conn,
  videoId: string,
  markdown: string,
  baseRevision: number,
  now = Date.now(),
): NotesRow | null {
  return (
    conn
      .update(notes)
      .set({
        markdown,
        revision: sql`${notes.revision} + 1`,
        edited: true,
        updatedAt: new Date(now),
      })
      .where(and(eq(notes.videoId, videoId), eq(notes.revision, baseRevision)))
      .returning()
      .get() ?? null
  );
}

/**
 * Stores an AI version, replacing whatever is there (a regenerate overwrites edits made before it
 * was requested). An edit saved after the job was queued wins instead: the person was still
 * working on the text, so the AI result is dropped rather than overwriting it.
 */
export function writeGeneratedNotes(
  conn: Conn,
  input: {
    videoId: string;
    markdown: string;
    model: string;
    transcriptRevision: number;
    requestedAt: number;
  },
  now = Date.now(),
): "written" | "kept_edit" {
  const current = findNotes(conn, input.videoId);
  if (current?.edited && current.updatedAt.getTime() > input.requestedAt) return "kept_edit";
  const row = {
    markdown: input.markdown,
    revision: (current?.revision ?? 0) + 1,
    edited: false,
    model: input.model,
    transcriptRevision: input.transcriptRevision,
    updatedAt: new Date(now),
  };
  conn
    .insert(notes)
    .values({ videoId: input.videoId, createdAt: new Date(now), ...row })
    .onConflictDoUpdate({ target: notes.videoId, set: row })
    .run();
  return "written";
}
