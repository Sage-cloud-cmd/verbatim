import type { MediaCleared, MediaRetentionDays, MyStorage } from "@verbatim/contract";
import { DomainError } from "@verbatim/core";
import {
  clearAudio,
  type DataPaths,
  type Db,
  findUserRow,
  findVideo,
  mediaRetentionDays,
  setMediaRetentionDays,
  storageUse,
} from "@verbatim/db";

/**
 * Audio on the server: people see and delete their own (settings, a video's player), admins
 * anyone's and choose how long it stays (the admin page). Text, notes and covers stay.
 */
export function createStorage(deps: { db: Db; paths: DataPaths; now?: () => number }) {
  const { db, paths } = deps;
  const now = deps.now ?? Date.now;

  return {
    mine(userId: string): MyStorage {
      return { ...storageUse(db, paths, userId), mediaRetentionDays: mediaRetentionDays(db) };
    },

    clearMine(userId: string): MediaCleared {
      return clearAudio(db, paths, { userId });
    },

    /** Another person's video, like a missing one, is `not_found`. */
    clearVideo(userId: string, id: string): MediaCleared {
      if (!findVideo(db, userId, id)) throw new DomainError("not_found", "视频不存在");
      const cleared = clearAudio(db, paths, { userId, videoId: id });
      if (cleared.skipped > 0) {
        throw new DomainError("conflict", "这个视频正在转录，转录完成后才能删除音频");
      }
      return cleared;
    },

    clearUser(id: string): MediaCleared {
      if (!findUserRow(db, id)) throw new DomainError("not_found", "账号不存在");
      return clearAudio(db, paths, { userId: id });
    },

    clearAll(): MediaCleared {
      return clearAudio(db, paths, "all");
    },

    /** Applies to audio already kept: the worker's next hourly cleanup deletes what is now older. */
    setRetention(days: MediaRetentionDays): void {
      setMediaRetentionDays(db, days, now());
    },
  };
}

export type Storage = ReturnType<typeof createStorage>;
