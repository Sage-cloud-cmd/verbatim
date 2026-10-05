import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { user } from "./auth-schema";
import type { Conn } from "./open";
import { uploadLinks } from "./schema";

export type UploadLinkRow = typeof uploadLinks.$inferSelect;

/** Neither used nor expired at `now`. */
const open = (now: number) =>
  and(isNull(uploadLinks.usedAt), gt(uploadLinks.expiresAt, new Date(now)));

export function insertUploadLink(conn: Conn, row: UploadLinkRow): void {
  conn.insert(uploadLinks).values(row).run();
}

export function countOpenUploadLinks(conn: Conn, userId: string, now = Date.now()): number {
  return (
    conn
      .select({ n: sql<number>`count(*)` })
      .from(uploadLinks)
      .where(and(eq(uploadLinks.userId, userId), open(now)))
      .get()?.n ?? 0
  );
}

/** The owner's link by id; another person's id is like a missing one. */
export function findUploadLink(conn: Conn, userId: string, id: string): UploadLinkRow | undefined {
  return conn
    .select()
    .from(uploadLinks)
    .where(and(eq(uploadLinks.userId, userId), eq(uploadLinks.id, id)))
    .get();
}

/** The link a code's hash belongs to, in any state; a disabled owner's links answer nothing. */
export function uploadLinkByCodeHash(conn: Conn, codeHash: string): UploadLinkRow | undefined {
  return conn
    .select({ link: uploadLinks })
    .from(uploadLinks)
    .innerJoin(user, eq(user.id, uploadLinks.userId))
    .where(and(eq(uploadLinks.codeHash, codeHash), sql`coalesce(${user.banned}, 0) = 0`))
    .get()?.link;
}

/** Points an open link at a new upload; false when the link is no longer open. */
export function bindUploadLinkUpload(
  conn: Conn,
  id: string,
  uploadId: string,
  now = Date.now(),
): boolean {
  return (
    conn
      .update(uploadLinks)
      .set({ uploadId })
      .where(and(eq(uploadLinks.id, id), open(now)))
      .returning({ id: uploadLinks.id })
      .all().length === 1
  );
}

/**
 * Marks an open link used for the upload it points at, before the video is made: of two
 * concurrent attempts only one gets true. `releaseUploadLink` undoes it when making the video fails.
 */
export function claimUploadLink(
  conn: Conn,
  id: string,
  uploadId: string,
  now = Date.now(),
): boolean {
  return (
    conn
      .update(uploadLinks)
      .set({ usedAt: new Date(now) })
      .where(and(eq(uploadLinks.id, id), eq(uploadLinks.uploadId, uploadId), open(now)))
      .returning({ id: uploadLinks.id })
      .all().length === 1
  );
}

export function releaseUploadLink(conn: Conn, id: string): void {
  conn
    .update(uploadLinks)
    .set({ usedAt: null })
    .where(and(eq(uploadLinks.id, id), isNull(uploadLinks.videoId)))
    .run();
}

export function setUploadLinkVideo(conn: Conn, id: string, videoId: string): void {
  conn.update(uploadLinks).set({ videoId }).where(eq(uploadLinks.id, id)).run();
}

/** Removes links that expired before `before`, used or not; returns how many. */
export function deleteUploadLinksExpiredBefore(conn: Conn, before: Date): number {
  return conn
    .delete(uploadLinks)
    .where(lt(uploadLinks.expiresAt, before))
    .returning({ id: uploadLinks.id })
    .all().length;
}
