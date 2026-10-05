import type { Limits } from "@verbatim/contract";
import { intFromEnv, type RuntimeConfig, runtimeConfig } from "@verbatim/db";

/** Limits from the environment. How long audio stays is a site setting, read per request. */
export type ServerLimits = Omit<Limits, "mediaRetentionDays">;

export type ApiConfig = RuntimeConfig & {
  /** Interface to listen on; only the reverse proxy should reach the API. */
  host: string;
  port: number;
  /** Where people reach Verbatim, e.g. `https://verbatim.example.com`; cookies and links use it. */
  publicOrigin: string;
  /** Extra origins allowed to call with a session (e.g. the Vite dev server). */
  trustedOrigins: string[];
  limits: ServerLimits;
  /** Validate every response against the contract (development and tests). */
  checkResponses: boolean;
  /**
   * The DeepTutor this server feeds (`DeepTutorStatus` in the contract), or null when none is
   * connected. `internalUrl` is how the API reaches it on this machine (its web port on loopback,
   * e.g. `http://127.0.0.1:3782`); `publicOrigin` where people open it. The admin account is one
   * made for Verbatim alone (`deploy/deeptutor/connect.sh`), never a person's.
   */
  deeptutor: DeepTutorConfig | null;
};

export type DeepTutorConfig = {
  internalUrl: string;
  publicOrigin: string;
  adminUser: string;
  adminPassword: string;
};

/** All four `VERBATIM_DEEPTUTOR_*` variables, or none: a half-filled set stops startup. */
function deeptutorConfig(env: Env): DeepTutorConfig | null {
  const names = ["URL", "PUBLIC_ORIGIN", "ADMIN_USER", "ADMIN_PASSWORD"] as const;
  const values = names.map((name) => env[`VERBATIM_DEEPTUTOR_${name}`]?.trim() ?? "");
  if (values.every((value) => value === "")) return null;
  const missing = names.filter((_, i) => values[i] === "");
  if (missing.length > 0) {
    throw new Error(`VERBATIM_DEEPTUTOR_${missing[0]} is missing: set all four or none`);
  }
  const [url, publicOrigin, adminUser, adminPassword] = values as [string, string, string, string];
  return {
    internalUrl: new URL(url).origin,
    publicOrigin: new URL(publicOrigin).origin,
    adminUser,
    adminPassword,
  };
}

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
    },
    checkResponses: env.NODE_ENV !== "production",
    deeptutor: deeptutorConfig(env),
  };
}
