// The admin page's storage and backup card. Each off-site state is reachable with
// `MOCK_OFFSITE=off|ok|late|failing bun run mock` (default `off`, as on a fresh server).
import type { OffsiteBackup, SystemStatus } from "@verbatim/contract";
import { isoAgo } from "./fixtures";

export const offsiteStates = [
  "off",
  "ok",
  "late",
  "failing",
] as const satisfies readonly OffsiteBackup["health"][];

const HOUR = 3_600_000;
const MB = 1024 * 1024;

function offsite(health: OffsiteBackup["health"]): OffsiteBackup {
  switch (health) {
    case "off":
      return { health, lastSuccessAt: null, lastAttemptAt: null, bytes: null, error: null };
    case "ok":
      return {
        health,
        lastSuccessAt: isoAgo(5 * HOUR),
        lastAttemptAt: isoAgo(5 * HOUR),
        bytes: 52 * MB,
        error: null,
      };
    case "late":
      return {
        health,
        lastSuccessAt: isoAgo(77 * HOUR),
        lastAttemptAt: isoAgo(77 * HOUR),
        bytes: 51 * MB,
        error: null,
      };
    case "failing":
      return {
        health,
        lastSuccessAt: isoAgo(29 * HOUR),
        lastAttemptAt: isoAgo(5 * HOUR),
        bytes: 51 * MB,
        error: "对象存储不认这把 AccessKey：检查 AccessKey ID 和 Secret 是否填对、是否被禁用",
      };
  }
}

/** The disk and backup figures are fixed; audio, people and retention come from the mock's state. */
export function mockSystemStatus(
  health: OffsiteBackup["health"],
  state: Pick<SystemStatus, "mediaRetentionDays" | "users" | "audioOlderThan">,
): SystemStatus {
  return {
    storage: {
      audioBytes: state.users.reduce((sum, u) => sum + u.audioBytes, 0),
      audioFiles: state.users.reduce((sum, u) => sum + u.audioFiles, 0),
      coverBytes: Math.round(9.4 * MB),
      databaseBytes: 38 * MB,
      backupBytes: 410 * MB,
      diskFreeBytes: 31 * 1024 * MB,
      diskTotalBytes: 45 * 1024 * MB,
    },
    ...state,
    backups: {
      local: { lastAt: isoAgo(5 * HOUR), count: 14 },
      offsite: offsite(health),
    },
  };
}
