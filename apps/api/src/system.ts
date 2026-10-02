// What the admin page shows about the server: disk use under the data directory, free space, each
// person's audio, how long audio stays, and how the backups are doing. `deploy/backup.ts` writes
// `backups/status.json`; this only reads it.
import type { Dirent } from "node:fs";
import { lstat, readdir, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { IsoDateTime, type OffsiteBackup, type SystemStatus } from "@verbatim/contract";
import {
  audioOlderThan,
  type Conn,
  type DataPaths,
  listUserRows,
  mediaRetentionDays,
  storageByUser,
} from "@verbatim/db";
import { z } from "zod";

/** The timer runs daily; a day and a half without a copy means it is not running. */
export const OFFSITE_LATE_MS = 36 * 3_600_000;

const SNAPSHOT = /^verbatim-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db$/;

/** The part of `status.json` the page needs; anything else in the file is ignored. */
const StatusFile = z.object({
  offsite: z.object({
    configured: z.boolean(),
    lastAttemptAt: IsoDateTime.nullable(),
    lastSuccessAt: IsoDateTime.nullable(),
    lastError: z.string().nullable(),
    bytes: z.number().int().nonnegative().nullable(),
  }),
});

const OFF: OffsiteBackup = {
  health: "off",
  lastSuccessAt: null,
  lastAttemptAt: null,
  bytes: null,
  error: null,
};

/** Health of the off-site copy from the backup's status file; never throws. */
export async function offsiteBackup(statusFile: string, now = Date.now()): Promise<OffsiteBackup> {
  let raw: string;
  try {
    raw = await readFile(statusFile, "utf8");
  } catch {
    return OFF;
  }
  let parsed: z.infer<typeof StatusFile>;
  try {
    parsed = StatusFile.parse(JSON.parse(raw));
  } catch {
    return { ...OFF, health: "failing", error: "备份状态文件读不出来，请看服务器上备份任务的日志" };
  }
  const o = parsed.offsite;
  if (!o.configured) return OFF;
  const base = {
    lastSuccessAt: o.lastSuccessAt,
    lastAttemptAt: o.lastAttemptAt,
    bytes: o.bytes,
    error: null,
  };
  if (o.lastError !== null) {
    return { ...base, health: "failing", error: o.lastError.slice(0, 500) || "上次异地备份失败" };
  }
  const late = o.lastSuccessAt === null || now - Date.parse(o.lastSuccessAt) > OFFSITE_LATE_MS;
  return { ...base, health: late ? "late" : "ok" };
}

/** Bytes and file count of everything under `dir`, not following links; 0 when it is missing. */
export async function treeSize(dir: string): Promise<{ bytes: number; files: number }> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return { bytes: 0, files: 0 };
  }
  let bytes = 0;
  let files = 0;
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = await treeSize(path);
      bytes += inner.bytes;
      files += inner.files;
    } else if (entry.isFile()) {
      bytes += await fileSize(path);
      files += 1;
    }
  }
  return { bytes, files };
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await lstat(path)).size;
  } catch {
    return 0;
  }
}

/** The daily database copies on this server, by their names (`verbatim-<UTC stamp>.db`). */
export async function localBackups(dir: string): Promise<SystemStatus["backups"]["local"]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  const stamps = names
    .map((name) => SNAPSHOT.exec(name))
    .filter((m) => m !== null)
    .map(([, y, mo, d, h, mi, s]) => `${y}-${mo}-${d}T${h}:${mi}:${s}Z`)
    .filter((iso) => !Number.isNaN(Date.parse(iso)))
    .sort();
  const last = stamps.at(-1);
  return last ? { lastAt: new Date(last).toISOString(), count: stamps.length } : null;
}

async function disk(dir: string) {
  try {
    const fs = await statfs(dir);
    return { free: fs.bavail * fs.bsize, total: fs.blocks * fs.bsize };
  } catch {
    return { free: null, total: null };
  }
}

/** Every account with what its videos take, largest audio first (then in the order they were made). */
function users(conn: Conn, paths: DataPaths): SystemStatus["users"] {
  const use = storageByUser(conn, paths);
  return listUserRows(conn)
    .map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      disabled: row.banned === true,
      ...(use.get(row.id) ?? { videos: 0, audioFiles: 0, audioBytes: 0 }),
    }))
    .sort((a, b) => b.audioBytes - a.audioBytes);
}

export async function systemStatus(input: {
  db: Conn;
  paths: DataPaths;
  /** The open database file; `:memory:` in tests. */
  dbFile: string;
  now?: number;
}): Promise<SystemStatus> {
  const { paths, dbFile } = input;
  const dataDir = paths.root;
  const backupsDir = join(dataDir, "backups");
  const onDisk = dbFile !== ":memory:" && dbFile !== "";
  const [kept, originals, covers, backups, db, wal, space, local, offsite] = await Promise.all([
    treeSize(paths.media),
    treeSize(paths.sources),
    treeSize(paths.covers),
    treeSize(backupsDir),
    onDisk ? fileSize(dbFile) : 0,
    onDisk ? fileSize(`${dbFile}-wal`) : 0,
    disk(dataDir),
    localBackups(backupsDir),
    offsiteBackup(join(backupsDir, "status.json"), input.now),
  ]);
  return {
    storage: {
      // Kept audio and originals not transcribed yet: what clearing audio would free.
      audioBytes: kept.bytes + originals.bytes,
      audioFiles: kept.files + originals.files,
      coverBytes: covers.bytes,
      databaseBytes: db + wal,
      backupBytes: backups.bytes,
      diskFreeBytes: space.free,
      diskTotalBytes: space.total,
    },
    mediaRetentionDays: mediaRetentionDays(input.db),
    audioOlderThan: audioOlderThan(input.db, input.now),
    users: users(input.db, paths),
    backups: { local, offsite },
  };
}
