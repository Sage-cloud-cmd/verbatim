import { type Limits, MCP_MAX_WAIT_SECONDS } from "@verbatim/contract";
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
  /**
   * How long an MCP call holds on for a transcript unless it says otherwise. It has to stay under
   * the tool-call timeout of the MCP clients in use, or they give up before the answer arrives.
   */
  mcpWaitSeconds: number;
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
      maxActiveJobsPerUser: intFromEnv(env, "VERBATIM_MAX_ACTIVE_JOBS", 60, 1, 300),
    },
    mcpWaitSeconds: intFromEnv(env, "VERBATIM_MCP_WAIT_SECONDS", 25, 0, MCP_MAX_WAIT_SECONDS),
    checkResponses: env.NODE_ENV !== "production",
  };
}
