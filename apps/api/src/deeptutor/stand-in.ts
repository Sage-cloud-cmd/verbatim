import { randomBytes } from "node:crypto";

/*
 * A stand-in for DeepTutor, for tests: the calls in ./client.ts over a real loopback socket,
 * answered the way DeepTutor 1.6.12 answers them (statuses and `detail` texts included), with the
 * state they change. Like the real one, a sign-in token carries the role its account had when it
 * signed in, deleting an account ends neither its sign-ins nor its grant, and an admin's MCP
 * servers are the one shared set (`local-admin`).
 */

export type StandInUser = { id: string; password: string; role: string };
type Session = { username: string; userId: string; role: string };
export type StandInCall = { method: string; path: string; as: string | null };
type Reply = { status: number; body: unknown };
/** What testing an MCP server finds: DeepTutor connects with the header and lists the tools. */
export type Probe = (target: {
  url: string;
  authorization: string | null;
}) => Promise<{ ok: boolean; tools: unknown[]; error: string }>;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const refuse = (status: number, detail: unknown): Reply => ({ status, body: { detail } });

const HANDOFFS_PER_MINUTE = 5;

export function standInDeepTutor(options: { probe?: Probe } = {}) {
  const adminUser = "verbatim-service";
  const adminPassword = `admin-${randomBytes(18).toString("base64url")}`;
  const users = new Map<string, StandInUser>([
    [adminUser, { id: "u_service", password: adminPassword, role: "admin" }],
  ]);
  const sessions = new Map<string, Session>();
  const issued: string[] = [];
  const grants = new Map<string, Record<string, unknown>>();
  /** Owner (an ordinary user's id, or `local-admin`) → server name → what was saved. */
  const servers = new Map<string, Map<string, { url: string; authorization: string | null }>>();
  const handoffs: { code: string; username: string; role: string; at: number }[] = [];
  const calls: StandInCall[] = [];
  const faults: { method: string; path: RegExp; reply: Reply | ((body: unknown) => Reply) }[] = [];

  const state = {
    /** What `admin/resources` lists as lendable. */
    lendable: [
      {
        profile_id: "p_api",
        name: "API",
        models: [
          { model_id: "m_fast", name: "fast", model: "fast-1" },
          { model_id: "m_deep", name: "deep", model: "deep-1" },
        ],
      },
    ] as { profile_id: string; name: string; models: Record<string, string>[] }[],
    /** Names of the deployment's own MCP servers: nobody may save one of their own under them. */
    sharedServers: new Set<string>(),
  };

  const byId = (id: string) => [...users].find(([, user]) => user.id === id);
  const emptyGrant = (userId: string) => ({
    version: 2,
    user_id: userId,
    models: { llm: [] },
    knowledge_bases: [],
    skills: [],
    partners: [],
    enabled_tools: null,
    mcp_tools: null,
    cli_apps: null,
    exec_enabled: null,
    learning_policy: null,
  });

  function assignable(userId: string): Reply | null {
    const found = byId(userId);
    if (!found) return refuse(404, "User not found");
    if (found[1].role === "admin") {
      return refuse(403, "Admin users use the main workspace and cannot receive assignments.");
    }
    return null;
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);
    const method = request.method;
    const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
    const session = bearer ? (sessions.get(bearer) ?? null) : null;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    calls.push({
      method,
      path: path.replace(/\/u_[0-9a-f]+/g, "/:id"),
      as: session?.username ?? (path === "/api/auth/login" ? `(${body?.username})` : null),
    });

    const fault = faults.findIndex((f) => f.method === method && f.path.test(path));
    if (fault >= 0) {
      const [{ reply }] = faults.splice(fault, 1) as [(typeof faults)[number]];
      const { status, body: answer } = typeof reply === "function" ? reply(body) : reply;
      return json(status, answer);
    }

    if (method === "POST" && path === "/api/auth/login") {
      const user = users.get(String(body?.username));
      if (!user || user.password !== body?.password) {
        return json(401, { detail: "Incorrect username or password" });
      }
      const token = `eyJ.${randomBytes(24).toString("base64url")}.sig`;
      sessions.set(token, { username: String(body?.username), userId: user.id, role: user.role });
      issued.push(token);
      return json(
        200,
        { ok: true, user_id: user.id, username: body?.username, role: user.role },
        { "set-cookie": `dt_token=${token}; HttpOnly; Max-Age=2592000; Path=/; SameSite=lax` },
      );
    }

    if (!session)
      return json(401, { detail: bearer ? "Invalid or expired token" : "Not authenticated" });

    // ---------------------------------------------------------- as the signed-in person

    const mcp = /^\/api\/space\/mcp\/servers\/([^/]+)(\/test)?$/.exec(path);
    if (mcp && (method === "POST" || method === "PUT")) {
      const name = mcp[1] as string;
      const config = (body?.config ?? {}) as { url?: string; headers?: Record<string, string> };
      const target = {
        url: config.url ?? "",
        authorization: config.headers?.Authorization ?? null,
      };
      if (mcp[2]) {
        const probe = options.probe ?? (async () => ({ ok: true, tools: [{}], error: "" }));
        return json(200, await probe(target));
      }
      if (state.sharedServers.has(name)) {
        return json(400, {
          detail: {
            code: "mcp.name_reserved",
            message: `'${name}' is already the name of a deployment server`,
          },
        });
      }
      const owner = session.role === "admin" ? "local-admin" : session.userId;
      if (!servers.has(owner)) servers.set(owner, new Map());
      servers.get(owner)?.set(name, target);
      return json(200, { servers: { [name]: { url: target.url } }, status: [] });
    }

    if (method === "POST" && path === "/api/auth/session-handoff") {
      const origin = String(body?.public_origin ?? "");
      if (!origin.startsWith("https://")) {
        return json(400, { detail: "Enter a valid HTTPS public origin" });
      }
      const at = Date.now();
      const minute = handoffs.filter(
        (h) =>
          h.username === session.username && Math.floor(h.at / 60_000) === Math.floor(at / 60_000),
      );
      if (minute.length >= HANDOFFS_PER_MINUTE) {
        return json(429, { detail: "Too many handoff requests. Try again later." });
      }
      const code = randomBytes(32).toString("base64url");
      handoffs.push({ code, username: session.username, role: session.role, at });
      return json(200, {
        ok: true,
        code,
        handoff_url: `${origin}/handoff?code=${code}`,
        expires_in: 300,
      });
    }

    // ---------------------------------------------------------- as an admin

    if (session.role !== "admin") return json(403, { detail: "Admin access required" });
    const reply = (answer: Reply) => json(answer.status, answer.body);

    if (path === "/api/auth/users" && method === "GET") {
      return json(
        200,
        [...users].map(([username, user]) => ({
          id: user.id,
          username,
          role: user.role,
          created_at: "",
          disabled: false,
          avatar: "",
          preset: "standard",
        })),
      );
    }
    if (path === "/api/auth/users" && method === "POST") {
      const username = String(body?.username ?? "");
      const password = String(body?.password ?? "");
      if (password.length < 8) {
        // Request validation quotes what was sent, the way FastAPI does.
        return json(422, {
          detail: [{ loc: ["body", "password"], msg: "too short", input: password }],
        });
      }
      if (users.has(username)) return json(409, { detail: "Username already taken" });
      const id = `u_${randomBytes(16).toString("hex")}`;
      users.set(username, { id, password, role: "user" });
      return json(201, { ok: true, user_id: id, username, role: "user", is_admin: false });
    }

    const account = /^\/api\/auth\/users\/([^/]+)(\/role)?$/.exec(path);
    if (account) {
      const username = account[1] as string;
      const user = users.get(username);
      if (account[2] && method === "PUT") {
        if (username === session.username)
          return reply(refuse(400, "You cannot change your own role"));
        if (!user) return reply(refuse(404, "User not found"));
        user.role = String(body?.role);
        return json(200, { ok: true, username, role: user.role });
      }
      if (!account[2] && method === "DELETE") {
        if (username === session.username) {
          return reply(refuse(400, "You cannot delete your own account"));
        }
        if (!users.delete(username)) return reply(refuse(404, "User not found"));
        return json(200, { ok: true });
      }
    }

    const reset = /^\/api\/multi-user\/learners\/([^/]+)\/credentials\/reset$/.exec(path);
    if (reset && method === "POST") {
      const refused = assignable(reset[1] as string);
      if (refused) return reply(refused);
      const password = String(body?.new_password ?? "");
      if (password.length < 8 || password.length > 128) {
        return json(422, { detail: [{ loc: ["body", "new_password"], input: password }] });
      }
      (byId(reset[1] as string)?.[1] as StandInUser).password = password;
      return json(200, { ok: true, device_credentials_revoked: 0 });
    }

    if (path === "/api/multi-user/admin/resources" && method === "GET") {
      return json(200, { models: { llm: state.lendable }, knowledge_bases: [], tools: [] });
    }

    const grant = /^\/api\/multi-user\/users\/([^/]+)\/grants$/.exec(path);
    if (grant && (method === "GET" || method === "PUT")) {
      const userId = grant[1] as string;
      const refused = assignable(userId);
      if (refused) return reply(refused);
      if (method === "PUT") {
        grants.set(userId, { ...emptyGrant(userId), ...(body?.grant as object) });
      }
      return json(200, { grant: grants.get(userId) ?? emptyGrant(userId) });
    }

    return json(404, { detail: "Not Found" });
  }

  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: handle });

  return {
    url: `http://127.0.0.1:${server.port}`,
    adminUser,
    adminPassword,
    users,
    grants,
    servers,
    handoffs,
    state,
    /** Every sign-in token handed out so far. */
    issued: () => [...issued],
    /** As if DeepTutor's secret had changed: every sign-in so far stops working. */
    expireSessions: () => sessions.clear(),
    /** The calls since the last `take`, as `who METHOD path`; a sign-in shows whose in brackets. */
    take(): string[] {
      return calls.splice(0).map((call) => `${call.as ?? "-"} ${call.method} ${call.path}`);
    },
    /** The next call matching answers `reply` instead of what it would. */
    failNext(method: string, path: RegExp, reply: Reply | ((body: unknown) => Reply)): void {
      faults.push({ method, path, reply });
    },
    /** A person's lent models, as `profile:model` names. */
    lent(userId: string): string[] {
      const llm = (
        grants.get(userId)?.models as { llm?: { profile_id: string; model_ids: string[] }[] }
      )?.llm;
      return (llm ?? []).flatMap((p) => p.model_ids.map((id) => `${p.profile_id}:${id}`));
    },
    stop: () => server.stop(true),
  };
}

export type StandInDeepTutor = ReturnType<typeof standInDeepTutor>;
