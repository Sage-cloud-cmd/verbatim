import type { Limits } from "@verbatim/contract";
import { DAY_MS, intFromEnv, type RuntimeConfig, runtimeConfig } from "@verbatim/db";

export type ApiConfig = RuntimeConfig & {
  /** Interface to listen on; only the reverse proxy should reach the API. */
  host: string;
  port: number;
  /** Where people reach Verbatim, e.g. `https://verbatim.example.com`; cookies and links use it. */
  publicOrigin: string;
  /** Extra origins allowed to call with a session (e.g. the Vite dev server). */
  trustedOrigins: string[];
  limits: Limits;
  /** Validate every response against the contract (development and tests). */
  checkResponses: boolean;
};

type Env = Record<string, string | undefined>;

export function apiConfig(env: Env = process.env): ApiConfig {
  const runtime = runtimeConfig(env);
  const port = intFromEnv(env, "VERBATIM_PORT", 5320, 1, 65535);
  const publicOrigin = new URL(env.VERBATIM_PUBLIC_ORIGIN || `http://localhost:${port}`).origin;
  return {
    ...runtime,
    host: env.VERBATIM_HOST || "127.0.0.1",
    port,
    publicOrigin,
    trustedOrigins: (env.VERBATIM_TRUSTED_ORIGINS ?? "")
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean)
      .map((o) => new URL(o).origin),
    limits: {
      maxUploadBytes: intFromEnv(env, "VERBATIM_MAX_UPLOAD_MB", 4096) * 1024 * 1024,
      maxDurationMs: runtime.maxDurationMs,
      maxActiveJobsPerUser: intFromEnv(env, "VERBATIM_MAX_ACTIVE_JOBS", 3, 1, 100),
      mediaRetentionDays:
        runtime.mediaRetentionMs === null ? null : runtime.mediaRetentionMs / DAY_MS,
    },
    checkResponses: env.NODE_ENV !== "production",
  };
}
