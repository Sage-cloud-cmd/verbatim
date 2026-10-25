import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DataPaths } from "./paths";

/**
 * How the worker's latest start-up self-test went (see `apps/worker/src/self-test.ts`), kept in a
 * small file in the data directory, where the API reads it for `/api/health`. `detail` says what
 * failed, for the server's log and whoever looks at the file; the public health answer has only
 * `ok` and `at`.
 */
export type SelfTestRecord = { ok: boolean; at: number; ms: number; detail: string | null };

const fileOf = (paths: DataPaths) => join(paths.root, "worker-self-test.json");

/** Replaces the record in one step: a reader sees the old one or the new one, never half. */
export function recordSelfTest(paths: DataPaths, record: SelfTestRecord): void {
  const file = fileOf(paths);
  writeFileSync(`${file}.part`, JSON.stringify(record));
  renameSync(`${file}.part`, file);
}

/** For a worker that runs no self-test (offline fakes): an old result would speak for it. */
export function clearSelfTest(paths: DataPaths): void {
  rmSync(fileOf(paths), { force: true });
}

/** The latest record; null when there is none, or it cannot be read as one. */
export function latestSelfTest(paths: DataPaths): SelfTestRecord | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(fileOf(paths), "utf8"));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { ok, at, ms, detail } = raw as Record<string, unknown>;
  if (typeof ok !== "boolean" || typeof at !== "number" || !Number.isSafeInteger(at)) return null;
  return {
    ok,
    at,
    ms: typeof ms === "number" && Number.isFinite(ms) ? ms : 0,
    detail: typeof detail === "string" ? detail : null,
  };
}
