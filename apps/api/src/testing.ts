import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Role } from "@verbatim/contract";
import type { Platforms } from "@verbatim/core";
import { fakePlatforms } from "@verbatim/db/testing";
import { createAccount } from "./admin";
import type { ApiConfig, ServerLimits } from "./config";
import { createServer } from "./server";

export const ORIGIN = "http://localhost:5320";

/** A full API over an in-memory database and a temp data directory. Call `cleanup()` after. */
export function testServer(
  options: { platforms?: Platforms; limits?: Partial<ServerLimits>; mcpWaitSeconds?: number } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "verbatim-api-"));
  const limits: ServerLimits = {
    maxUploadBytes: 1024 * 1024,
    maxDurationMs: 3 * 3_600_000,
    maxActiveJobsPerUser: 3,
    ...options.limits,
  };
  const config: ApiConfig = {
    dataDir: dir,
    dbPath: ":memory:",
    secretFile: join(dir, "secret.key"),
    maxDurationMs: 3 * 3_600_000,
    host: "127.0.0.1",
    port: 0,
    publicOrigin: ORIGIN,
    trustedOrigins: [],
    limits,
    // Tests that reach /mcp through the app must not sit waiting for a worker that is not there,
    // unless waiting is what they are about.
    mcpWaitSeconds: options.mcpWaitSeconds ?? 0,
    checkResponses: true,
  };
  const server = createServer(config, options.platforms ?? fakePlatforms());
  let counter = 0;

  async function request(
    path: string,
    init: RequestInit & { cookie?: string; bearer?: string; json?: unknown } = {},
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", ORIGIN);
    if (init.cookie) headers.set("cookie", init.cookie);
    if (init.bearer) headers.set("authorization", `Bearer ${init.bearer}`);
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    return server.app.request(`${ORIGIN}${path}`, { ...init, headers, body });
  }

  /** Creates an account and signs it in; returns its id and session cookie. */
  async function signedIn(role: Role = "member") {
    counter += 1;
    const email = `person${counter}@example.test`;
    const password = `correct-horse-${counter}-battery`;
    const row = await createAccount(server.auth, server.db, {
      email,
      name: `P${counter}`,
      password,
      role,
    });
    const response = await request("/api/auth/sign-in/email", {
      method: "POST",
      json: { email, password },
    });
    if (!response.ok) throw new Error(`sign-in failed: ${response.status}`);
    const cookie = response.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return { id: row.id, email, password, cookie };
  }

  return {
    ...server,
    config,
    request,
    signedIn,
    cleanup() {
      // Downloads still under way are settled now, while there is a database to record it in.
      void server.downloads.stop();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
