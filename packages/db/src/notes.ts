import { and, desc, eq, lt, sql } from "drizzle-orm";
import type { Conn } from "./open";
import { notes, notesVersions } from "./schema";

export type NotesRow = typeof notes.$inferSelect;
export type NotesVersionRow = typeof notesVersions.$inferSelect;
/** A version as listed: everything but the text, and the text's length in characters. */
export type NotesVersionEntry = Omit<NotesVersionRow, "markdown" | "id" | "videoId"> & {
  length: number;
};

/** Earlier versions kept per video; older ones are dropped as new ones come in. */
export const NOTES_VERSIONS_KEPT = 30;

export function findNotes(conn: Conn, videoId: string): NotesRow | undefined {
  return conn.select().from(notes).where(eq(notes.videoId, videoId)).get();
}

/**
 * Copies the notes about to be replaced into their history, unless the new text is the same, and
 * keeps only the newest `NOTES_VERSIONS_KEPT`. Call in the transaction that replaces them.
 */
function keepVersion(conn: Conn, current: NotesRow, nextMarkdown: string, now: number): void {
  if (current.markdown === nextMarkdown) return;
  conn
    .insert(notesVersions)
    .values({
      videoId: current.videoId,
      revision: current.revision,
      markdown: current.markdown,
      edited: current.edited,
      model: current.model,
      writtenAt: current.updatedAt,
      replacedAt: new Date(now),
    })
    .run();
  const oldestKept = conn
    .select({ revision: notesVersions.revision })
    .from(notesVersions)
    .where(eq(notesVersions.videoId, current.videoId))
    .orderBy(desc(notesVersions.revision))
    .limit(1)
    .offset(NOTES_VERSIONS_KEPT - 1)
    .get();
  if (!oldestKept) return;
  conn
    .delete(notesVersions)
    .where(
      and(
        eq(notesVersions.videoId, current.videoId),
        lt(notesVersions.revision, oldestKept.revision),
      ),
    )
    .run();
}

/**
 * A person's edit, applied only if nobody saved since `baseRevision` (optimistic lock). The
 * version it replaces goes into the history. Returns the saved row, or null when the revision
 * moved on.
 */
export function editNotes(
  conn: Conn,
  videoId: string,
  markdown: string,
  baseRevision: number,
  now = Date.now(),
): NotesRow | null {
  return conn.transaction(
    (tx) => {
      const current = findNotes(tx, videoId);
      if (current?.revision !== baseRevision) return null;
      keepVersion(tx, current, markdown, now);
      return (
        tx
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
    },
    { behavior: "immediate" },
  );
}

/**
 * Stores an AI version, replacing whatever is there (a regenerate overwrites edits made before it
 * was requested; the replaced version goes into the history). An edit saved after the job was
 * queued wins instead: the person was still working on the text, so the AI result is dropped
 * rather than overwriting it.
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
  return conn.transaction(
    (tx) => {
      const current = findNotes(tx, input.videoId);
      if (current?.edited && current.updatedAt.getTime() > input.requestedAt) return "kept_edit";
      if (current) keepVersion(tx, current, input.markdown, now);
      const row = {
        markdown: input.markdown,
        revision: (current?.revision ?? 0) + 1,
        edited: false,
        model: input.model,
        transcriptRevision: input.transcriptRevision,
        updatedAt: new Date(now),
      };
      tx.insert(notes)
        .values({ videoId: input.videoId, createdAt: new Date(now), ...row })
        .onConflictDoUpdate({ target: notes.videoId, set: row })
        .run();
      return "written";
    },
    { behavior: "immediate" },
  );
}

/** A video's earlier notes, newest first, without their text. */
export function listNotesVersions(conn: Conn, videoId: string): NotesVersionEntry[] {
  return conn
    .select({
      revision: notesVersions.revision,
      edited: notesVersions.edited,
      model: notesVersions.model,
      writtenAt: notesVersions.writtenAt,
      replacedAt: notesVersions.replacedAt,
      length: sql<number>`length(${notesVersions.markdown})`,
    })
    .from(notesVersions)
    .where(eq(notesVersions.videoId, videoId))
    .orderBy(desc(notesVersions.revision))
    .all();
}

export function findNotesVersion(
  conn: Conn,
  videoId: string,
  revision: number,
): NotesVersionRow | undefined {
  return conn
    .select()
    .from(notesVersions)
    .where(and(eq(notesVersions.videoId, videoId), eq(notesVersions.revision, revision)))
    .get();
}
