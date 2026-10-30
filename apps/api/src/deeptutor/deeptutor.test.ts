import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import {
  AdminDeepTutor,
  AdminUser,
  AdminUserList,
  ApiError,
  DeepTutorStatus,
  OpenDeepTutorResponse,
} from "@verbatim/contract";
import { ORIGIN, testServer } from "../testing";
import { type StandInDeepTutor, standInDeepTutor } from "./stand-in";

const DEEPTUTOR = "https://deeptutor.example.test";

let server: ReturnType<typeof testServer>;
let dt: StandInDeepTutor | undefined;
/** Everything the server wrote to the console during a test. */
let logged: string[];

beforeEach(() => {
  logged = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(String).join(" "));
    });
  }
});
afterEach(() => {
  mock.restore();
  server.cleanup();
  dt?.stop();
  dt = undefined;
});

/**
 * A Verbatim server connected to a stand-in DeepTutor. The stand-in tests an MCP server the way
 * DeepTutor does, by really listing its tools: here, on this Verbatim's own `/mcp`.
 */
function connected(): StandInDeepTutor {
  const standIn = standInDeepTutor({
    async probe({ url, authorization }) {
      const response = await server.request(new URL(url).pathname, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
          ...(authorization ? { authorization } : {}),
        },
        json: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
      if (!response.ok) {
        return {
          ok: false,
          tools: [],
          error: `Client error '${response.status}' for url '${url}'`,
        };
      }
      const { result } = (await response.json()) as { result: { tools: unknown[] } };
      return { ok: true, tools: result.tools, error: "" };
    },
  });
  dt = standIn;
  server = testServer({
    deeptutor: {
      internalUrl: standIn.url,
      publicOrigin: DEEPTUTOR,
      adminUser: standIn.adminUser,
      adminPassword: standIn.adminPassword,
    },
  });
  return standIn;
}

type AccountRow = {
  dt_user_id: string;
  dt_username: string;
  password_cipher: string;
  role: string;
  mcp_token_id: string | null;
  ready_at: number | null;
  last_error: string | null;
};
const account = (userId: string) =>
  server.db.$client
    .query("SELECT * FROM deeptutor_accounts WHERE user_id = ?")
    .get(userId) as AccountRow | null;

const open = (cookie: string, next?: string) =>
  server.request("/api/deeptutor/open", {
    method: "POST",
    cookie,
    json: next === undefined ? {} : { next },
  });

async function opened(cookie: string, next?: string): Promise<string> {
  const response = await open(cookie, next);
  expect(response.status).toBe(200);
  return OpenDeepTutorResponse.parse(await response.json()).url;
}

async function refusal(response: Response) {
  return { status: response.status, ...ApiError.parse(await response.json()).error };
}

const status = async (cookie: string) =>
  DeepTutorStatus.parse(await (await server.request("/api/deeptutor", { cookie })).json());

const adminStatus = async (cookie: string) =>
  AdminDeepTutor.parse(await (await server.request("/api/admin/deeptutor", { cookie })).json());

const repair = (cookie: string, id: string) =>
  server.request(`/api/admin/users/${id}/deeptutor`, { method: "POST", cookie });

/** The Verbatim token wired into a person's own MCP server in DeepTutor. */
function wiredToken(standIn: StandInDeepTutor, email: string): string {
  const user = standIn.users.get(email);
  const target = user ? standIn.servers.get(user.id)?.get("Verbatim") : undefined;
  return target?.authorization?.replace(/^Bearer /, "") ?? "";
}

test("the first open makes the account ready step by step and returns a one-time link to `next`", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  const url = await opened(alice.cookie, "/chat/abc?tab=1");
  const made = standIn.users.get(alice.email);
  const handoff = standIn.handoffs[0];
  expect({
    calls: standIn.take(),
    url,
    handoffFor: handoff?.username,
    lent: standIn.lent(made?.id ?? ""),
    state: await status(alice.cookie),
  }).toEqual({
    calls: [
      `(${standIn.adminUser}) POST /api/auth/login`,
      `${standIn.adminUser} POST /api/auth/users`,
      `${standIn.adminUser} GET /api/multi-user/users/:id/grants`,
      `${standIn.adminUser} GET /api/multi-user/admin/resources`,
      `${standIn.adminUser} PUT /api/multi-user/users/:id/grants`,
      `(${alice.email}) POST /api/auth/login`,
      `${alice.email} POST /api/space/mcp/servers/Verbatim/test`,
      `${alice.email} PUT /api/space/mcp/servers/Verbatim`,
      `(${alice.email}) POST /api/auth/login`,
      `${alice.email} POST /api/auth/session-handoff`,
    ],
    url: `${DEEPTUTOR}/handoff?code=${handoff?.code}&next=${encodeURIComponent("/chat/abc?tab=1")}`,
    handoffFor: alice.email,
    lent: ["p_api:m_fast", "p_api:m_deep"],
    state: { enabled: true, url: DEEPTUTOR, account: "ready", problem: null },
  });
});

test("each person's MCP server is saved under their own sign-in, with a token for their own library", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  const bob = await server.signedIn();
  await opened(alice.cookie);
  await opened(bob.cookie);
  const ids = [alice, bob].map((person) => standIn.users.get(person.email)?.id ?? "");
  expect({
    owners: [...standIn.servers.keys()].sort(),
    url: standIn.servers.get(ids[0] ?? "")?.get("Verbatim")?.url,
    alice: await server.tokens.auth.userForToken("mcp", wiredToken(standIn, alice.email)),
    bob: await server.tokens.auth.userForToken("mcp", wiredToken(standIn, bob.email)),
    tokens: server.tokens.list(alice.id).map((token) => `${token.kind}:${token.name}`),
    recorded: account(alice.id)?.mcp_token_id === server.tokens.list(alice.id)[0]?.id,
  }).toEqual({
    owners: [...ids].sort(),
    url: `${ORIGIN}/mcp`,
    alice: alice.id,
    bob: bob.id,
    tokens: ["mcp:DeepTutor"],
    recorded: true,
  });
});

test("a second open makes nothing again: it checks, signs in and hands off", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  await opened(alice.cookie);
  standIn.take();
  const kept = () => ({
    accounts: standIn.users.size,
    password: standIn.users.get(alice.email)?.password,
    cipher: account(alice.id)?.password_cipher,
    token: wiredToken(standIn, alice.email),
    tokens: server.tokens.list(alice.id).map((token) => token.id),
  });
  const before = kept();
  await opened(alice.cookie);
  expect({ calls: standIn.take(), kept: kept() }).toEqual({
    calls: [
      `${standIn.adminUser} GET /api/multi-user/users/:id/grants`,
      `(${alice.email}) POST /api/auth/login`,
      `${alice.email} POST /api/auth/session-handoff`,
    ],
    kept: before,
  });
});

test("the password is sealed at rest, and no answer, kept reason or log line carries a password, sign-in or token", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn();
  const bob = await server.signedIn();
  const secrets: string[] = [standIn.adminPassword];
  const answers: string[] = [];
  const attempt = async (cookie: string) => {
    const response = await open(cookie);
    answers.push(await response.clone().text());
    answers.push(await (await server.request("/api/deeptutor", { cookie })).text());
    return response.status;
  };

  // A DeepTutor that quotes what it was sent back in its refusals: in words, and field by field.
  standIn.failNext("POST", /\/api\/auth\/users$/, (body) => {
    const { password } = body as { password: string };
    secrets.push(password);
    return { status: 500, body: { detail: `could not store password ${password}` } };
  });
  standIn.failNext("POST", /\/api\/auth\/users$/, (body) => {
    const { password } = body as { password: string };
    secrets.push(password);
    return { status: 422, body: { detail: [{ loc: ["body", "password"], input: password }] } };
  });
  const aliceTries = [await attempt(alice.cookie), await attempt(alice.cookie)];

  standIn.failNext("POST", /\/test$/, (body) => {
    const token = (body as { config: { headers: { Authorization: string } } }).config.headers
      .Authorization;
    secrets.push(token.replace(/^Bearer /, ""));
    return { status: 200, body: { ok: false, tools: [], error: `401 Unauthorized for ${token}` } };
  });
  standIn.failNext("PUT", /\/servers\/Verbatim$/, () => ({
    status: 400,
    body: { detail: `rejected the session ${standIn.issued().at(-1)}` },
  }));
  const bobTries = [await attempt(bob.cookie), await attempt(bob.cookie)];

  const worked = [await attempt(alice.cookie), await attempt(bob.cookie)];
  answers.push(await (await repair(admin.cookie, bob.id)).text());
  answers.push(await (await server.request("/api/admin/users", { cookie: admin.cookie })).text());
  answers.push(
    await (await server.request("/api/admin/deeptutor", { cookie: admin.cookie })).text(),
  );

  for (const person of [alice, bob]) {
    secrets.push(standIn.users.get(person.email)?.password ?? "missing");
    secrets.push(...server.tokens.list(person.id).map(() => wiredToken(standIn, person.email)));
  }
  secrets.push(...standIn.issued());
  const database = Buffer.from(server.db.$client.serialize()).toString("latin1");
  const leaked = (text: string) => secrets.filter((secret) => text.includes(secret)).length;
  // The link is the one thing an answer is for; it is neither kept nor logged.
  const codes = standIn.handoffs.map((handoff) => handoff.code);

  expect({
    tries: [aliceTries, bobTries, worked],
    passwords: [alice, bob].map((person) =>
      /^[\w-]{24,}$/.test(standIn.users.get(person.email)?.password ?? ""),
    ),
    answers: leaked(answers.join("\n")),
    database: leaked(database) + codes.filter((code) => database.includes(code)).length,
    logs:
      leaked(logged.join("\n")) + codes.filter((code) => logged.join("\n").includes(code)).length,
    logLines: logged.filter((line) => line.startsWith("deeptutor:")).length,
  }).toEqual({
    tries: [
      [503, 503],
      [503, 503],
      [200, 200],
    ],
    passwords: [true, true],
    answers: 0,
    database: 0,
    logs: 0,
    logLines: 4,
  });
  expect(answers.join("\n")).toContain("could not store password ***");
  expect(answers.join("\n")).toContain("401 Unauthorized for Bearer ***");
  expect(answers.join("\n")).toContain("rejected the session ***");
});

test("an account DeepTutor already has under the name is taken over: same account, new password, its grant as it was", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  standIn.users.set(alice.email, {
    id: "u_0123abcd",
    password: "from-the-old-script",
    role: "user",
  });
  standIn.grants.set("u_0123abcd", {
    models: { llm: [{ profile_id: "p_api", model_ids: ["m_fast"] }] },
  });
  await opened(alice.cookie);
  expect({
    accounts: standIn.users.size,
    kept: account(alice.id)?.dt_user_id,
    passwordReplaced: standIn.users.get(alice.email)?.password !== "from-the-old-script",
    lent: standIn.lent("u_0123abcd"),
    wired: await server.tokens.auth.userForToken("mcp", wiredToken(standIn, alice.email)),
  }).toEqual({
    accounts: 2,
    kept: "u_0123abcd",
    passwordReplaced: true,
    lent: ["p_api:m_fast"],
    wired: alice.id,
  });
});

test("a DeepTutor admin of the same name is left exactly as it is, and the open says why it failed", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  const foreign = { id: "u_00aa", password: "the-owner-typed-this", role: "admin" };
  standIn.users.set(alice.email, { ...foreign });
  const response = await open(alice.cookie);
  const reason = expect.stringContaining("同名的管理员账号");
  expect({
    ...(await refusal(response)),
    foreign: standIn.users.get(alice.email),
    row: account(alice.id),
    state: await status(alice.cookie),
    tokens: server.tokens.list(alice.id).length,
  }).toEqual({
    status: 503,
    code: "unavailable",
    message: reason,
    foreign,
    row: null,
    state: { enabled: true, url: DEEPTUTOR, account: "failed", problem: reason },
    tokens: 0,
  });
});

test("a Verbatim admin is a DeepTutor admin without a grant or an MCP server of their own, and the role follows Verbatim both ways", async () => {
  const standIn = connected();
  const owner = await server.signedIn("admin");
  const boss = await server.signedIn("admin");
  const setRole = (role: "admin" | "member") =>
    server.request(`/api/admin/users/${boss.id}`, {
      method: "PATCH",
      cookie: owner.cookie,
      json: { role },
    });
  const seen = () => {
    const id = standIn.users.get(boss.email)?.id ?? "";
    return {
      role: standIn.users.get(boss.email)?.role,
      signedInAs: standIn.handoffs.at(-1)?.role,
      lent: standIn.lent(id),
      servers: [...standIn.servers.keys()].map((key) => (key === id ? "own" : key)),
      tokens: server.tokens.list(boss.id).length,
    };
  };

  await opened(boss.cookie);
  const asAdmin = { ...seen(), calls: standIn.take().filter((call) => /grants|mcp/.test(call)) };
  await setRole("member");
  await opened(boss.cookie);
  const asMember = seen();
  await setRole("admin");
  await opened(boss.cookie);
  const { role, signedInAs, tokens } = seen();
  const again = { role, signedInAs, tokens };

  expect({ asAdmin, asMember, again }).toEqual({
    asAdmin: { role: "admin", signedInAs: "admin", lent: [], servers: [], tokens: 0, calls: [] },
    asMember: {
      role: "user",
      signedInAs: "user",
      lent: ["p_api:m_fast", "p_api:m_deep"],
      servers: ["own"],
      tokens: 1,
    },
    again: { role: "admin", signedInAs: "admin", tokens: 0 },
  });
});

test("a step that fails is kept with its reason, and the next open goes on from where it stopped", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn();
  standIn.failNext("POST", /\/test$/, {
    status: 200,
    body: { ok: false, tools: [], error: "ConnectError: All connection attempts failed" },
  });
  const failed = await refusal(await open(alice.cookie));
  const listed = AdminUserList.parse(
    await (await server.request("/api/admin/users", { cookie: admin.cookie })).json(),
  );
  const afterFailure = {
    failed,
    state: await status(alice.cookie),
    listed: listed.users.find((user) => user.id === alice.id)?.deeptutor,
    ready: (await adminStatus(admin.cookie)).accounts,
    tokens: server.tokens.list(alice.id).length,
  };
  standIn.take();
  await opened(alice.cookie);
  const reason = expect.stringContaining("All connection attempts failed");
  expect({
    afterFailure,
    resumed: standIn.take(),
    state: await status(alice.cookie),
    ready: (await adminStatus(admin.cookie)).accounts,
  }).toEqual({
    afterFailure: {
      failed: { status: 503, code: "unavailable", message: reason },
      state: { enabled: true, url: DEEPTUTOR, account: "failed", problem: reason },
      listed: "failed",
      ready: 0,
      tokens: 0,
    },
    resumed: [
      `${standIn.adminUser} GET /api/multi-user/users/:id/grants`,
      `(${alice.email}) POST /api/auth/login`,
      `${alice.email} POST /api/space/mcp/servers/Verbatim/test`,
      `${alice.email} PUT /api/space/mcp/servers/Verbatim`,
      `(${alice.email}) POST /api/auth/login`,
      `${alice.email} POST /api/auth/session-handoff`,
    ],
    state: { enabled: true, url: DEEPTUTOR, account: "ready", problem: null },
    ready: 1,
  });
});

test("a server connected to no DeepTutor says so everywhere", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const listed = AdminUserList.parse(
    await (await server.request("/api/admin/users", { cookie: admin.cookie })).json(),
  );
  expect({
    state: await status(admin.cookie),
    open: await refusal(await open(admin.cookie)),
    admin: await adminStatus(admin.cookie),
    repair: (await repair(admin.cookie, admin.id)).status,
    listed: listed.users.map((user) => user.deeptutor),
  }).toEqual({
    state: { enabled: false, url: null, account: "none", problem: null },
    open: { status: 503, code: "unavailable", message: "这台服务器没有连接 DeepTutor" },
    admin: {
      enabled: false,
      url: null,
      reachable: false,
      problem: null,
      lendableModels: 0,
      accounts: 0,
    },
    repair: 503,
    listed: ["none"],
  });
});

test("everyone opens their own account only, and only an admin sets one up again", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn();
  const bob = await server.signedIn();
  await opened(alice.cookie);
  await opened(bob.cookie);
  expect({
    opened: standIn.handoffs.map((handoff) => handoff.username),
    another: (await repair(alice.cookie, bob.id)).status,
    own: (await repair(alice.cookie, alice.id)).status,
    nobody: (await repair(admin.cookie, "no-such-person")).status,
    admin: (await repair(admin.cookie, bob.id)).status,
  }).toEqual({
    opened: [alice.email, bob.email],
    another: 403,
    own: 403,
    nobody: 404,
    admin: 200,
  });
});

test("setting an account up again replaces its password and its token, and they work", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn();
  await opened(alice.cookie);
  const before = {
    password: standIn.users.get(alice.email)?.password,
    token: wiredToken(standIn, alice.email),
  };
  // Changed by hand inside DeepTutor since: setting up again lends every model once more, and
  // leaves what else was granted.
  const id = standIn.users.get(alice.email)?.id ?? "";
  standIn.grants.set(id, {
    models: { llm: [{ profile_id: "p_api", model_ids: ["m_fast"] }] },
    knowledge_bases: [{ resource_id: "admin:kb:physics" }],
  });
  const response = await repair(admin.cookie, alice.id);
  const row = AdminUser.parse(await response.json());
  const token = wiredToken(standIn, alice.email);
  expect({
    row: { id: row.id, deeptutor: row.deeptutor },
    passwordReplaced: standIn.users.get(alice.email)?.password !== before.password,
    tokenReplaced: token !== before.token,
    oldToken: await server.tokens.auth.userForToken("mcp", before.token),
    newToken: await server.tokens.auth.userForToken("mcp", token),
    tokens: server.tokens.list(alice.id).length,
    lent: standIn.lent(id),
    knowledgeBases: standIn.grants.get(id)?.knowledge_bases,
    opens: (await open(alice.cookie)).status,
  }).toEqual({
    row: { id: alice.id, deeptutor: "ready" },
    passwordReplaced: true,
    tokenReplaced: true,
    oldToken: null,
    newToken: alice.id,
    tokens: 1,
    lent: ["p_api:m_fast", "p_api:m_deep"],
    knowledgeBases: [{ resource_id: "admin:kb:physics" }],
    opens: 200,
  });
});

test("deleting a Verbatim account takes back the models and deletes the DeepTutor account it kept: never an admin's, never one it did not keep", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const second = await server.signedIn("admin");
  const alice = await server.signedIn();
  const carol = await server.signedIn();
  await opened(alice.cookie);
  await opened(second.cookie);
  // An account of carol's name that Verbatim never took over: she never opened DeepTutor.
  standIn.users.set(carol.email, { id: "u_ca401", password: "made-by-hand-0123", role: "user" });
  const aliceId = standIn.users.get(alice.email)?.id ?? "";
  const lentBefore = standIn.lent(aliceId).length;
  const statuses: number[] = [];
  for (const person of [alice, second, carol]) {
    const response = await server.request(`/api/admin/users/${person.id}`, {
      method: "DELETE",
      cookie: admin.cookie,
    });
    statuses.push(response.status);
    await server.deeptutor.settled();
  }
  expect({
    statuses,
    lentBefore,
    alice: standIn.users.has(alice.email),
    lent: standIn.lent(aliceId),
    second: standIn.users.get(second.email)?.role,
    carol: standIn.users.get(carol.email)?.password,
  }).toEqual({
    statuses: [204, 204, 204],
    lentBefore: 2,
    alice: false,
    lent: [],
    second: "admin",
    carol: "made-by-hand-0123",
  });
});

test("a fifth open within a minute is refused before DeepTutor would refuse the sixth", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) statuses.push((await open(alice.cookie)).status);
  expect({ statuses, handoffs: standIn.handoffs.length }).toEqual({
    statuses: [200, 200, 200, 200, 429],
    handoffs: 4,
  });
});

test("two opens at once make one account", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  const both = await Promise.all([open(alice.cookie), open(alice.cookie)]);
  const calls = standIn.take();
  expect({
    statuses: both.map((response) => response.status),
    created: calls.filter((call) => call.endsWith("POST /api/auth/users")).length,
    resets: calls.filter((call) => call.includes("credentials/reset")).length,
    saved: calls.filter((call) => call.includes("PUT /api/space/mcp")).length,
  }).toEqual({ statuses: [200, 200], created: 1, resets: 0, saved: 1 });
});

test("a password DeepTutor stopped accepting is replaced at the next open", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  await opened(alice.cookie);
  const id = standIn.users.get(alice.email)?.id;
  (standIn.users.get(alice.email) as { password: string }).password = "changed-inside-deeptutor";
  standIn.take();
  const response = await open(alice.cookie);
  expect({
    status: response.status,
    calls: standIn.take(),
    sameAccount: standIn.users.get(alice.email)?.id === id,
    state: (await status(alice.cookie)).account,
  }).toEqual({
    status: 200,
    calls: [
      `${standIn.adminUser} GET /api/multi-user/users/:id/grants`,
      `(${alice.email}) POST /api/auth/login`,
      `${standIn.adminUser} POST /api/multi-user/learners/:id/credentials/reset`,
      `${standIn.adminUser} GET /api/multi-user/users/:id/grants`,
      `(${alice.email}) POST /api/auth/login`,
      `${alice.email} POST /api/auth/session-handoff`,
    ],
    sameAccount: true,
    state: "ready",
  });
});

test("an attempt that died right after making the account is picked up, even with a password that cannot be read back", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn();
  standIn.users.set(alice.email, {
    id: "u_dead01",
    password: "lost-with-the-process",
    role: "user",
  });
  server.db.$client.run(
    `INSERT INTO deeptutor_accounts
       (user_id, dt_user_id, dt_username, password_cipher, role, created_at, updated_at)
     VALUES (?, 'u_dead01', ?, 'v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'user', 0, 0)`,
    [alice.id, alice.email],
  );
  const before = {
    state: (await status(alice.cookie)).account,
    ready: (await adminStatus(admin.cookie)).accounts,
  };
  const response = await open(alice.cookie);
  expect({
    before,
    status: response.status,
    accounts: standIn.users.size,
    kept: account(alice.id)?.dt_user_id,
    state: (await status(alice.cookie)).account,
    ready: (await adminStatus(admin.cookie)).accounts,
    lent: standIn.lent("u_dead01").length,
    wired: await server.tokens.auth.userForToken("mcp", wiredToken(standIn, alice.email)),
  }).toEqual({
    before: { state: "none", ready: 0 },
    status: 200,
    accounts: 2,
    kept: "u_dead01",
    state: "ready",
    ready: 1,
    lent: 2,
    wired: alice.id,
  });
});

test("an account deleted inside DeepTutor is made again, with models, a token and an MCP server", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  await opened(alice.cookie);
  const old = { id: standIn.users.get(alice.email)?.id, token: wiredToken(standIn, alice.email) };
  standIn.users.delete(alice.email);
  const response = await open(alice.cookie);
  const id = standIn.users.get(alice.email)?.id ?? "";
  expect({
    status: response.status,
    anotherAccount: id !== "" && id !== old.id,
    kept: account(alice.id)?.dt_user_id === id,
    lent: standIn.lent(id),
    oldToken: await server.tokens.auth.userForToken("mcp", old.token),
    newToken: await server.tokens.auth.userForToken("mcp", wiredToken(standIn, alice.email)),
    tokens: server.tokens.list(alice.id).length,
  }).toEqual({
    status: 200,
    anotherAccount: true,
    kept: true,
    lent: ["p_api:m_fast", "p_api:m_deep"],
    oldToken: null,
    newToken: alice.id,
    tokens: 1,
  });
});

test("a token the person deleted in Verbatim is replaced in DeepTutor at the next open", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  await opened(alice.cookie);
  const [token] = server.tokens.list(alice.id);
  await server.request(`/api/tokens/${token?.id}`, { method: "DELETE", cookie: alice.cookie });
  await opened(alice.cookie);
  expect({
    wired: await server.tokens.auth.userForToken("mcp", wiredToken(standIn, alice.email)),
    tokens: server.tokens.list(alice.id).length,
  }).toEqual({ wired: alice.id, tokens: 1 });
});

test("with no model to lend the account still opens and the admin page counts none; a model added later is lent at the next open", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn();
  standIn.state.lendable = [];
  const first = (await open(alice.cookie)).status;
  const id = standIn.users.get(alice.email)?.id ?? "";
  const without = { first, lent: standIn.lent(id), page: await adminStatus(admin.cookie) };
  standIn.state.lendable = [
    {
      profile_id: "p_new",
      name: "New",
      models: [
        { model_id: "m_one", name: "one", model: "one" },
        { model_id: "m_two", name: "two", model: "two" },
      ],
    },
    { profile_id: "p_empty", name: "Empty", models: [] },
  ];
  const second = (await open(alice.cookie)).status;
  expect({
    without,
    second,
    lent: standIn.lent(id),
    profiles: (standIn.grants.get(id) as { models: { llm: unknown[] } } | undefined)?.models.llm
      .length,
    page: (await adminStatus(admin.cookie)).lendableModels,
  }).toEqual({
    without: {
      first: 200,
      lent: [],
      page: {
        enabled: true,
        url: DEEPTUTOR,
        reachable: true,
        problem: null,
        lendableModels: 0,
        accounts: 1,
      },
    },
    second: 200,
    lent: ["p_new:m_one", "p_new:m_two"],
    profiles: 1,
    page: 2,
  });
});

test("the admin page checks Verbatim's own sign-in afresh and says what is wrong; a sign-in DeepTutor forgot is renewed", async () => {
  const standIn = connected();
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn();
  const bob = await server.signedIn();
  await opened(alice.cookie);

  standIn.expireSessions();
  const renewed = (await open(bob.cookie)).status;

  (standIn.users.get(standIn.adminUser) as { password: string }).password =
    "rotated-elsewhere-0123";
  const rejected = await adminStatus(admin.cookie);
  standIn.stop();
  const down = await adminStatus(admin.cookie);
  const whileDown = await refusal(await open(alice.cookie));
  const readyAfterwards = (await adminStatus(admin.cookie)).accounts;

  expect({ renewed, rejected, down, whileDown, readyAfterwards }).toEqual({
    renewed: 200,
    rejected: {
      enabled: true,
      url: DEEPTUTOR,
      reachable: false,
      problem: expect.stringContaining("VERBATIM_DEEPTUTOR_ADMIN_PASSWORD"),
      lendableModels: 0,
      accounts: 2,
    },
    down: {
      enabled: true,
      url: DEEPTUTOR,
      reachable: false,
      problem: expect.stringContaining("连不上 DeepTutor"),
      lendableModels: 0,
      accounts: 2,
    },
    whileDown: {
      status: 503,
      code: "unavailable",
      message: expect.stringContaining("连不上 DeepTutor"),
    },
    readyAfterwards: 1,
  });
});

test("a name DeepTutor keeps for its shared MCP servers is reported as that, with no token left behind", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  standIn.state.sharedServers.add("Verbatim");
  expect({
    ...(await refusal(await open(alice.cookie))),
    tokens: server.tokens.list(alice.id).length,
  }).toEqual({
    status: 503,
    code: "unavailable",
    message: expect.stringContaining("重名"),
    tokens: 0,
  });
});

test("a sign-in link that points anywhere but the connected DeepTutor is not passed on", async () => {
  const standIn = connected();
  const alice = await server.signedIn();
  standIn.failNext("POST", /\/session-handoff$/, {
    status: 200,
    body: { ok: true, code: "x", handoff_url: "https://elsewhere.example.test/handoff?code=x" },
  });
  const response = await open(alice.cookie);
  const text = await response.clone().text();
  expect({ ...(await refusal(response)), passedOn: text.includes("elsewhere") }).toEqual({
    status: 503,
    code: "unavailable",
    message: expect.any(String),
    passedOn: false,
  });
});
