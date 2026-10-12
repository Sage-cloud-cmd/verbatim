import type { Db } from "@verbatim/db";
import { authTables } from "@verbatim/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { authPlugins } from "./auth-plugins";

export type AuthConfig = {
  db: Db;
  secret: string;
  /** The public origin, e.g. `https://verbatim.example.com`. */
  baseURL: string;
  trustedOrigins: string[];
};

export function createAuth(config: AuthConfig) {
  return betterAuth({
    appName: "Verbatim",
    baseURL: config.baseURL,
    basePath: "/api/auth",
    secret: config.secret,
    trustedOrigins: config.trustedOrigins,
    database: drizzleAdapter(config.db, { provider: "sqlite", schema: authTables }),
    // Accounts are created by admins only; there is no sign-up, invite or email verification.
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 10,
      maxPasswordLength: 200,
    },
    plugins: authPlugins(),
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * Better Auth endpoints the web app may call directly, and the one of our own that sits beside
 * them (`replace-weak-password`, answered by auth-gate). Everything else under `/api/auth` is
 * closed: sign-up is off, and user administration goes through `/api/admin/*` so its guards
 * (last admin, not yourself) cannot be bypassed via the admin plugin's own endpoints.
 */
export const openAuthPaths = new Set([
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
  "/api/auth/get-session",
  "/api/auth/change-password",
  "/api/auth/replace-weak-password",
  "/api/auth/update-user",
  "/api/auth/list-sessions",
  "/api/auth/revoke-session",
  "/api/auth/revoke-sessions",
  "/api/auth/revoke-other-sessions",
  "/api/auth/ok",
  "/api/auth/error",
]);
