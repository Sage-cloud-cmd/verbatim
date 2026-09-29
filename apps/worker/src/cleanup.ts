import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  allMediaFiles,
  type DataPaths,
  type Db,
  deleteMediaFile,
  deleteUpload,
  expiredUploads,
  findJob,
  isActive,
  latestJobs,
  pruneHeartbeats,
  videoById,
} from "@verbatim/db";

const HOUR = 3_600_000;

function entries(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir) : [];
}

function olderThan(path: string, ageMs: number, now: number): boolean {
  try {
    return now - statSync(path).mtimeMs > ageMs;
  } catch {
    return false;
  }
}

/**
 * Hourly housekeeping. Removes audio past its retention, abandoned uploads, originals nobody
 * will transcribe any more, and scratch left by crashed runs. Text is never deleted.
 * Directories are only removed once they are an hour old, so work that is just being committed
 * (files written first, database row second) is never caught in between.
 */
export function cleanUp(
  db: Db,
  paths: DataPaths,
  options: { mediaRetentionMs: number; now?: number },
): void {
  const now = options.now ?? Date.now();

  const kept = new Set<string>();
  for (const media of allMediaFiles(db)) {
    if (media.expiresAt.getTime() <= now) {
      rmSync(join(paths.media, media.videoId), { recursive: true, force: true });
      deleteMediaFile(db, media.videoId);
    } else {
      kept.add(media.videoId);
    }
  }
  for (const videoId of entries(paths.media)) {
    const dir = join(paths.media, videoId);
    if (!kept.has(videoId) && olderThan(dir, HOUR, now))
      rmSync(dir, { recursive: true, force: true });
  }

  for (const upload of expiredUploads(db, now)) {
    rmSync(upload.path, { force: true });
    deleteUpload(db, upload.id);
  }
  // Uploads expire after 24 hours, so any file older than that is a leftover (e.g. a cut-off PUT).
  for (const name of entries(paths.uploads)) {
    const path = join(paths.uploads, name);
    if (olderThan(path, 25 * HOUR, now)) rmSync(path, { force: true });
  }

  for (const videoId of entries(paths.sources)) {
    const dir = join(paths.sources, videoId);
    if (!olderThan(dir, HOUR, now)) continue;
    const video = videoById(db, videoId);
    const pending = video && isActive(latestJobs(db, [videoId], "transcribe").get(videoId));
    if (!video || (!pending && olderThan(dir, options.mediaRetentionMs, now))) {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  for (const name of entries(paths.incoming)) {
    const dir = join(paths.incoming, name);
    if (olderThan(dir, 24 * HOUR, now)) rmSync(dir, { recursive: true, force: true });
  }
  for (const jobId of entries(paths.work)) {
    const dir = join(paths.work, jobId);
    if (findJob(db, jobId)?.state !== "running" && olderThan(dir, HOUR, now)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  pruneHeartbeats(db, now);
}
