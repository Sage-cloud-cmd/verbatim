import { z } from "zod";

/*
 * The calls Verbatim makes to DeepTutor's own HTTP API (HKUDS/DeepTutor v1.6.12), and nothing
 * else. Everything is JSON over loopback: `baseUrl` is DeepTutor's web port, which proxies
 * `/api/*` to its backend and tells it the request came from a private host (password sign-in is
 * refused from anywhere else once `private_login_hosts` is set).
 *
 * Nothing here logs. Passwords, sign-in tokens and MCP tokens only ever travel in the request
 * that needs them; whatever DeepTutor says back when it refuses is kept as one short line with
 * every secret of that request cut out, so it can be shown and stored.
 */

const TIMEOUT_MS = 15_000;
const SESSION_COOKIE = "dt_token";
const MAX_DETAIL = 160;
/** Seconds DeepTutor waits for one of the person's MCP tools; transcripts are long reads. */
const MCP_TOOL_TIMEOUT = 120;

/** `http`: DeepTutor answered with a refusal. `invalid`: it answered something this code cannot read. */
export type DeepTutorFailure = "unreachable" | "timeout" | "http" | "invalid";

export class DeepTutorError extends Error {
  override readonly name = "DeepTutorError";
  constructor(
    readonly kind: DeepTutorFailure,
    /** The HTTP status of a refusal. */
    readonly status: number | null = null,
    /** DeepTutor's own one-line reason, secrets cut out; null when it gave none in words. */
    readonly detail: string | null = null,
    /** Its machine-readable reason where it has one, e.g. `mcp.name_reserved`. */
    readonly code: string | null = null,
  ) {
    super(kind === "http" ? `DeepTutor answered ${status}` : `DeepTutor call failed: ${kind}`);
  }
}

export const isRefusal = (error: unknown, status: number): error is DeepTutorError =>
  error instanceof DeepTutorError && error.kind === "http" && error.status === status;

export type DeepTutorRole = "admin" | "user";
export type DeepTutorUser = { id: string; username: string; role: string };
/** What a grant lends: per model profile, the models in it. */
export type LentModels = { profile_id: string; model_ids: string[] }[];
export type Grant = Record<string, unknown>;
/** Where a person's own MCP server points: Verbatim's `/mcp`, with that person's token. */
export type McpTarget = { url: string; token: string };

const Created = z.object({ user_id: z.string().min(1) });
const User = z.object({ id: z.string(), username: z.string(), role: z.string() });
// `/api/auth/users` answers a plain list; its multi-user twin wraps the same list in `users`.
const Users = z.union([z.array(User), z.object({ users: z.array(User) })]);
const Resources = z.object({
  models: z.object({
    llm: z
      .array(
        z.object({
          profile_id: z.string(),
          models: z.array(z.object({ model_id: z.string() })).default([]),
        }),
      )
      .default([]),
  }),
});
const GrantReply = z.object({ grant: z.record(z.string(), z.unknown()) });
const Probe = z.object({
  ok: z.boolean(),
  tools: z.array(z.unknown()).default([]),
  error: z.string().nullish(),
});
const Handoff = z.object({ handoff_url: z.string().min(1) });

function oneLine(text: string, secrets: readonly string[]): string {
  let clean = text;
  for (const secret of secrets) if (secret) clean = clean.split(secret).join("***");
  clean = clean.replace(/\s+/g, " ").trim();
  return clean.length > MAX_DETAIL ? `${clean.slice(0, MAX_DETAIL - 1)}…` : clean;
}

/**
 * DeepTutor's reason for a refusal: `detail` as a sentence, or as `{ code, message }`. A list
 * (request validation) quotes what was sent, field by field, and is never passed on.
 */
function reasonOf(body: unknown, secrets: readonly string[]) {
  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === "string") return { detail: oneLine(detail, secrets), code: null };
  if (detail !== null && typeof detail === "object" && !Array.isArray(detail)) {
    const { code, message } = detail as { code?: unknown; message?: unknown };
    return {
      detail: typeof message === "string" ? oneLine(message, secrets) : null,
      code: typeof code === "string" ? code : null,
    };
  }
  return { detail: null, code: null };
}

function parsed<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) throw new DeepTutorError("invalid");
  return result.data;
}

/** A name or id as one path segment (a username is an email address). */
const segment = (value: string) => encodeURIComponent(value);

const mcpServer = (target: McpTarget) => ({
  config: {
    type: "streamableHttp",
    url: target.url,
    headers: { Authorization: `Bearer ${target.token}` },
    tool_timeout: MCP_TOOL_TIMEOUT,
  },
  secrets: {},
});

export function createDeepTutorClient(options: { baseUrl: string; timeoutMs?: number }) {
  const { baseUrl } = options;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  /**
   * One call. `secrets` are the values this request carries (the bearer is added to them), so
   * they can be cut out of DeepTutor's answer should it quote them. Redirects are not followed:
   * a body with a password in it goes to the configured address or nowhere.
   */
  async function send(
    method: string,
    path: string,
    init: { bearer?: string; body?: unknown; secrets?: string[] } = {},
  ): Promise<{ response: Response; body: unknown; secrets: string[] }> {
    const secrets = [...(init.secrets ?? []), ...(init.bearer ? [init.bearer] : [])];
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          accept: "application/json",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        redirect: "manual",
        signal,
      });
      text = await response.text();
    } catch {
      throw new DeepTutorError(signal.aborted ? "timeout" : "unreachable");
    }
    let body: unknown = null;
    try {
      body = text === "" ? null : JSON.parse(text);
    } catch {
      // Not JSON (a proxy's error page): judged by the status alone.
    }
    if (!response.ok) {
      const { detail, code } = reasonOf(body, secrets);
      throw new DeepTutorError("http", response.status, detail, code);
    }
    return { response, body, secrets };
  }

  return {
    /** Signs in and returns the sign-in token (a JWT), which DeepTutor sends as a cookie only. */
    async login(username: string, password: string): Promise<string> {
      const { response } = await send("POST", "/api/auth/login", {
        body: { username, password },
        secrets: [password],
      });
      for (const cookie of response.headers.getSetCookie()) {
        const [name, ...value] = (cookie.split(";")[0] ?? "").split("=");
        if (name?.trim() === SESSION_COOKIE && value.join("=") !== "") return value.join("=");
      }
      throw new DeepTutorError("invalid");
    },

    /** Makes an ordinary account and returns its id. A taken name is a refusal with status 409. */
    async createUser(admin: string, username: string, password: string): Promise<string> {
      const { body } = await send("POST", "/api/auth/users", {
        bearer: admin,
        body: { username, password, preset: "standard" },
        secrets: [password],
      });
      return parsed(Created, body).user_id;
    },

    async listUsers(admin: string): Promise<DeepTutorUser[]> {
      const { body } = await send("GET", "/api/auth/users", { bearer: admin });
      const users = parsed(Users, body);
      return Array.isArray(users) ? users : users.users;
    },

    async setRole(admin: string, username: string, role: DeepTutorRole): Promise<void> {
      await send("PUT", `/api/auth/users/${segment(username)}/role`, {
        bearer: admin,
        body: { role },
      });
    },

    async deleteUser(admin: string, username: string): Promise<void> {
      await send("DELETE", `/api/auth/users/${segment(username)}`, { bearer: admin });
    },

    /** Ordinary accounts only: DeepTutor refuses an admin's with 403 and a missing one with 404. */
    async resetPassword(admin: string, userId: string, password: string): Promise<void> {
      await send("POST", `/api/multi-user/learners/${segment(userId)}/credentials/reset`, {
        bearer: admin,
        body: { new_password: password },
        secrets: [password],
      });
    },

    /** The models an admin may lend: those behind an API key, not the ones tied to someone's login. */
    async lendableModels(admin: string): Promise<LentModels> {
      const { body } = await send("GET", "/api/multi-user/admin/resources", { bearer: admin });
      return parsed(Resources, body)
        .models.llm.map((profile) => ({
          profile_id: profile.profile_id,
          model_ids: profile.models.map((model) => model.model_id).filter((id) => id !== ""),
        }))
        .filter((profile) => profile.profile_id !== "" && profile.model_ids.length > 0);
    },

    /** An ordinary account's grant; DeepTutor refuses an admin's with 403 (admins need none). */
    async grant(admin: string, userId: string): Promise<Grant> {
      const { body } = await send("GET", `/api/multi-user/users/${segment(userId)}/grants`, {
        bearer: admin,
      });
      return parsed(GrantReply, body).grant;
    },

    /** Replaces the whole grant: pass what `grant` returned, with the one field changed. */
    async saveGrant(admin: string, userId: string, grant: Grant): Promise<void> {
      await send("PUT", `/api/multi-user/users/${segment(userId)}/grants`, {
        bearer: admin,
        body: { grant },
      });
    },

    /**
     * Has DeepTutor connect to the server as described, without saving anything. `session` is the
     * person's own sign-in: there is no way to set up somebody else's MCP server.
     */
    async testMcpServer(
      session: string,
      name: string,
      target: McpTarget,
    ): Promise<{ ok: boolean; tools: number; error: string | null }> {
      const { body, secrets } = await send("POST", `/api/space/mcp/servers/${segment(name)}/test`, {
        bearer: session,
        body: mcpServer(target),
        secrets: [target.token],
      });
      const probe = parsed(Probe, body);
      return {
        ok: probe.ok,
        tools: probe.tools.length,
        error: probe.error ? oneLine(probe.error, secrets) : null,
      };
    },

    /** Saves the server under `session`'s person; a second save under the same name replaces it. */
    async saveMcpServer(session: string, name: string, target: McpTarget): Promise<void> {
      await send("PUT", `/api/space/mcp/servers/${segment(name)}`, {
        bearer: session,
        body: mcpServer(target),
        secrets: [target.token],
      });
    },

    /**
     * A one-time link that signs a browser in as `session`'s person at `publicOrigin`; it expires
     * in five minutes. DeepTutor makes at most 5 a minute per person (429 beyond).
     */
    async handoff(session: string, publicOrigin: string): Promise<string> {
      const { body } = await send("POST", "/api/auth/session-handoff", {
        bearer: session,
        body: { public_origin: publicOrigin },
      });
      return parsed(Handoff, body).handoff_url;
    },
  };
}

export type DeepTutorClient = ReturnType<typeof createDeepTutorClient>;
