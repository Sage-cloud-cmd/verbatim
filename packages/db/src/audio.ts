import { type Dirent, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { MediaCleared, StorageUse } from "@verbatim/contract";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { deleteMediaFile } from "./files";
import type { Conn } from "./open";
import type { DataPaths } from "./paths";
import { isActive, latestJobs } from "./queue";
import { mediaFiles, videos } from "./schema";
import { DAY_MS } from "./settings";

/*
 * A video's audio is what the server holds of its sound: the copy kept after transcription
 * (`media/<id>/`, a `media_files` row) and an original still waiting in `sources/<id>/` (not
 * transcribed yet, or failed). People delete their own, admins anyone's. Text, notes and covers
 * are never part of it.
 */

/** Files and bytes under `dir`, not following links; nothing when it is missing. */
export function dirUsage(dir: string): { files: number; bytes: number } {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return { files: 0, bytes: 0 };
  }
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = dirUsage(path);
      files += inner.files;
      bytes += inner.bytes;
    } else if (entry.isFile()) {
      try {
        bytes += lstatSync(path).size;
        files += 1;
      } catch {
        // gone meanwhile
      }
    }
  }
  return { files, bytes };
}

/** Whose audio: one video of a person's, all of a person's videos, or every video. */
export type AudioScope = { userId: string; videoId?: string } | "all";

function videoIdsIn(conn: Conn, scope: AudioScope): string[] {
  const where =
    scope === "all"
      ? undefined
      : and(
          eq(videos.userId, scope.userId),
          scope.videoId === undefined ? undefined : eq(videos.id, scope.videoId),
        );
  return conn
    .select({ id: videos.id })
    .from(videos)
    .where(where)
    .all()
    .map((v) => v.id);
}

/**
 * Deletes the audio of every video in `scope` and reports what it freed. A video whose
 * transcription is queued or running keeps its audio (counted in `skipped`): the job reads it.
 * The check and the deletion share one write transaction per video, so a transcription queued or
 * claimed at that moment either finds the video skipped or finds no audio and fails, saying why
 * (`noAudioReason`). Clearing what is already gone frees nothing.
 */
export function clearAudio(conn: Conn, paths: DataPaths, scope: AudioScope): MediaCleared {
  const cleared: MediaCleared = { files: 0, bytes: 0, skipped: 0 };
  for (const id of videoIdsIn(conn, scope)) {
    conn.transaction(
      (tx) => {
        if (isActive(latestJobs(tx, [id], "transcribe").get(id))) {
          cleared.skipped += 1;
          return;
        }
        for (const dir of [join(paths.media, id), join(paths.sources, id)]) {
          const used = dirUsage(dir);
          rmSync(dir, { recursive: true, force: true });
          cleared.files += used.files;
          cleared.bytes += used.bytes;
        }
        deleteMediaFile(tx, id);
      },
      { behavior: "immediate" },
    );
  }
  return cleared;
}

const nothing = (): StorageUse => ({ videos: 0, audioFiles: 0, audioBytes: 0 });

/**
 * Each person's footprint, by user id (only people with videos appear). Kept audio is counted
 * from `media_files`; originals from the disk, since they have no row.
 */
export function storageByUser(
  conn: Conn,
  paths: DataPaths,
  userId?: string,
): Map<string, StorageUse> {
  const mine = userId === undefined ? undefined : eq(videos.userId, userId);
  const use = new Map<string, StorageUse>();
  const of = (owner: string) => {
    const entry = use.get(owner) ?? nothing();
    use.set(owner, entry);
    return entry;
  };
  for (const row of conn
    .select({ owner: videos.userId, n: sql<number>`count(*)` })
    .from(videos)
    .where(mine)
    .groupBy(videos.userId)
    .all()) {
    of(row.owner).videos = row.n;
  }
  for (const row of conn
    .select({
      owner: videos.userId,
      n: sql<number>`count(*)`,
      bytes: sql<number>`coalesce(sum(${mediaFiles.bytes}), 0)`,
    })
    .from(mediaFiles)
    .innerJoin(videos, eq(videos.id, mediaFiles.videoId))
    .where(mine)
    .groupBy(videos.userId)
    .all()) {
    const entry = of(row.owner);
    entry.audioFiles += row.n;
    entry.audioBytes += row.bytes;
  }
  let waiting: string[];
  try {
    waiting = readdirSync(paths.sources);
  } catch {
    waiting = [];
  }
  for (let i = 0; i < waiting.length; i += 500) {
    const owners = conn
      .select({ id: videos.id, owner: videos.userId })
      .from(videos)
      .where(and(inArray(videos.id, waiting.slice(i, i + 500)), mine))
      .all();
    for (const { id, owner } of owners) {
      const used = dirUsage(join(paths.sources, id));
      const entry = of(owner);
      entry.audioFiles += used.files;
      entry.audioBytes += used.bytes;
    }
  }
  return use;
}

export function storageUse(conn: Conn, paths: DataPaths, userId: string): StorageUse {
  return storageByUser(conn, paths, userId).get(userId) ?? nothing();
}

/** The retention choices shorter than for good, and the kept audio each would delete now. */
export const RETENTION_CHOICES = [30, 90, 180] as const;

export function audioOlderThan(conn: Conn, now = Date.now()) {
  return RETENTION_CHOICES.map((days) => {
    const row = conn
      .select({
        n: sql<number>`count(*)`,
        bytes: sql<number>`coalesce(sum(${mediaFiles.bytes}), 0)`,
      })
      .from(mediaFiles)
      .where(lte(mediaFiles.createdAt, new Date(now - days * DAY_MS)))
      .get();
    return { days, files: row?.n ?? 0, bytes: row?.bytes ?? 0 };
  });
}
