import { copyFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { coverFile, type DataPaths, type Db, updateVideo, videoById } from "@verbatim/db";

/**
 * Puts a cover file in place as the video's cover and records when (and, when known, where it
 * came from). A video deleted meanwhile keeps nothing behind.
 */
export function saveCover(
  db: Db,
  paths: DataPaths,
  videoId: string,
  file: string,
  source: string | null,
  at: number,
): void {
  mkdirSync(paths.covers, { recursive: true });
  const dest = coverFile(paths, videoId);
  try {
    renameSync(file, dest);
  } catch {
    copyFileSync(file, dest);
    rmSync(file, { force: true });
  }
  updateVideo(db, videoId, { coverAt: new Date(at), ...(source ? { coverSource: source } : {}) });
  if (!videoById(db, videoId)) rmSync(dest, { force: true });
}
