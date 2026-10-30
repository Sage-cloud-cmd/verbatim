import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  allMediaFiles,
  DAY_MS,
  type DataPaths,
  type Db,
  deleteInvitesEndedBefore,
  deleteMediaFile,
  deleteUpload,
  deleteUploadLinksExpiredBefore,
  expiredUploads,
  findJob,
  isActive,
  latestJobs,
  mediaExpiry,
  mediaRetentionMs,
  pruneHeartbeats,
  videoById,
} from "@verbatim/db";

const HOUR = 3_600_000;
/** How long a failed transcription's original stays for another try while audio is kept for good. */
const FAILED_ORIGINAL_MS = 30 * DAY_MS;
/** Expired upload links stay this long, so an MCP client asking about one still gets "expired". */
const UPLOAD_LINK_GRACE_MS = 3 * DAY_MS;
/** Expired or stopped invitations stay this long: the admin page still shows who joined. */
const ENDED_INVITE_MS = 30 * DAY_MS;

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
 * Hourly housekeeping. Removes audio past the retention an admin set (read now, so a change
 * applies to audio already kept; none while it is for good), abandoned uploads (those started
 * through an upload link too), upload links a few days after they expired, invitations a month
 * after they expired or were stopped (the accounts made through them stay), originals nobody
 * will transcribe any more, covers of deleted videos, and scratch left by crashed runs. Text is
 * never deleted. Files are only removed once they are an hour old, so work that is just being
 * committed (files written first, database row second) is never caught in between.
 */
export function cleanUp(db: Db, paths: DataPaths, options: { now?: number } = {}): void {
  const now = options.now ?? Date.now();
  const retentionMs = mediaRetentionMs(db);

  const kept = new Set<string>();
  for (const media of allMediaFiles(db)) {
    const expiry = mediaExpiry(media, retentionMs);
    if (expiry !== null && expiry.getTime() <= now) {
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
  deleteUploadLinksExpiredBefore(db, new Date(now - UPLOAD_LINK_GRACE_MS));
  deleteInvitesEndedBefore(db, new Date(now - ENDED_INVITE_MS));
  // Uploads expire after 24 hours, so any file older than that is a leftover (e.g. a cut-off PUT).
  for (const name of entries(paths.uploads)) {
    const path = join(paths.uploads, name);
    if (olderThan(path, 25 * HOUR, now)) rmSync(path, { force: true });
  }

  // An original still here was not transcribed: it waits for its job, or a while for a retry.
  const failedOriginalMs = retentionMs ?? FAILED_ORIGINAL_MS;
  for (const videoId of entries(paths.sources)) {
    const dir = join(paths.sources, videoId);
    if (!olderThan(dir, HOUR, now)) continue;
    const video = videoById(db, videoId);
    const pending = video && isActive(latestJobs(db, [videoId], "transcribe").get(videoId));
    if (!video || (!pending && olderThan(dir, failedOriginalMs, now))) {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Covers live as long as their video: `covers/<videoId>.jpg`.
  for (const name of entries(paths.covers)) {
    const path = join(paths.covers, name);
    if (olderThan(path, HOUR, now) && !videoById(db, name.replace(/\.jpg$/, ""))) {
      rmSync(path, { force: true });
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
