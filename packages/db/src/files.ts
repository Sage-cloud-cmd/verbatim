import { and, eq, lt } from "drizzle-orm";
import type { Conn } from "./open";
import { mediaFiles, uploads } from "./schema";

export type UploadRow = typeof uploads.$inferSelect;
export type MediaFileRow = typeof mediaFiles.$inferSelect;

export function insertUpload(conn: Conn, row: UploadRow): void {
  conn.insert(uploads).values(row).run();
}

export function findUpload(conn: Conn, userId: string, id: string): UploadRow | undefined {
  return conn
    .select()
    .from(uploads)
    .where(and(eq(uploads.userId, userId), eq(uploads.id, id)))
    .get();
}

export function setUploadReceived(conn: Conn, id: string, receivedBytes: number): void {
  conn.update(uploads).set({ receivedBytes }).where(eq(uploads.id, id)).run();
}

export function deleteUpload(conn: Conn, id: string): void {
  conn.delete(uploads).where(eq(uploads.id, id)).run();
}

export function expiredUploads(conn: Conn, now = Date.now()): UploadRow[] {
  return conn
    .select()
    .from(uploads)
    .where(lt(uploads.expiresAt, new Date(now)))
    .all();
}

export function saveMediaFile(conn: Conn, row: MediaFileRow): void {
  const { videoId, ...rest } = row;
  conn
    .insert(mediaFiles)
    .values(row)
    .onConflictDoUpdate({ target: mediaFiles.videoId, set: rest })
    .run();
}

export function findMediaFile(conn: Conn, videoId: string): MediaFileRow | undefined {
  return conn.select().from(mediaFiles).where(eq(mediaFiles.videoId, videoId)).get();
}

export function allMediaFiles(conn: Conn): MediaFileRow[] {
  return conn.select().from(mediaFiles).all();
}

export function deleteMediaFile(conn: Conn, videoId: string): void {
  conn.delete(mediaFiles).where(eq(mediaFiles.videoId, videoId)).run();
}
