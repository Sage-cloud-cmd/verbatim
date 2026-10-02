import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { and, eq, lt } from "drizzle-orm";
import type { Conn } from "./open";
import { type DataPaths, sourceFile } from "./paths";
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

/**
 * When kept audio goes under the retention in force now (not the one it was saved under, so a
 * changed setting applies to audio already kept): saved + retention; never while it is null.
 * The `expires_at` column is still written but no longer read.
 */
export function mediaExpiry(media: MediaFileRow, retentionMs: number | null): Date | null {
  return retentionMs === null ? null : new Date(media.createdAt.getTime() + retentionMs);
}

/** A video's kept audio while the retention keeps it (the file itself may still be missing). */
export function keptMediaFile(
  conn: Conn,
  videoId: string,
  retentionMs: number | null,
  now = Date.now(),
): MediaFileRow | undefined {
  const media = findMediaFile(conn, videoId);
  if (!media) return undefined;
  const expiry = mediaExpiry(media, retentionMs);
  return expiry === null || expiry.getTime() > now ? media : undefined;
}

export function allMediaFiles(conn: Conn): MediaFileRow[] {
  return conn.select().from(mediaFiles).all();
}

export function deleteMediaFile(conn: Conn, videoId: string): void {
  conn.delete(mediaFiles).where(eq(mediaFiles.videoId, videoId)).run();
}

/**
 * Audio on disk that a video can be transcribed from again without its platform: the original
 * (an upload or an extension import, until it is transcribed), else the audio kept after it was.
 * Null when neither is there any more.
 */
export function storedAudio(
  conn: Conn,
  paths: DataPaths,
  videoId: string,
  retentionMs: number | null,
  now = Date.now(),
): { path: string; filename: string } | null {
  const original = sourceFile(paths, videoId);
  if (original) return { path: original, filename: basename(original) };
  const kept = keptMediaFile(conn, videoId, retentionMs, now);
  const path = kept && join(paths.media, kept.path);
  return path && existsSync(path) ? { path, filename: basename(path) } : null;
}
