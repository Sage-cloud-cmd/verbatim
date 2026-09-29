import { resolve } from "node:path";

/** Settings both the API and the worker read, from the same environment variables. */
export type RuntimeConfig = {
  dataDir: string;
  dbPath: string;
  secretFile: string;
  maxDurationMs: number;
  mediaRetentionMs: number;
};

type Env = Record<string, string | undefined>;

/** A positive integer from the environment, within bounds; anything else stops startup. */
export function intFromEnv(env: Env, name: string, fallback: number, min = 1, max = 1e12): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

export function runtimeConfig(env: Env = process.env): RuntimeConfig {
  const dataDir = resolve(env.VERBATIM_DATA_DIR || "data");
  return {
    dataDir,
    dbPath: env.VERBATIM_DB_PATH ? resolve(env.VERBATIM_DB_PATH) : `${dataDir}/verbatim.db`,
    secretFile: env.VERBATIM_SECRET_FILE
      ? resolve(env.VERBATIM_SECRET_FILE)
      : `${dataDir}/secret.key`,
    maxDurationMs: intFromEnv(env, "VERBATIM_MAX_DURATION_MINUTES", 180) * 60_000,
    mediaRetentionMs: intFromEnv(env, "VERBATIM_MEDIA_RETENTION_DAYS", 7) * 86_400_000,
  };
}
