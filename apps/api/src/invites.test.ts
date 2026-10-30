import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  AcceptInviteResponse,
  AdminInvite,
  AdminInviteList,
  ApiError,
  INVITE_HEADER,
  InviteInfo,
  Me,
  UPLOAD_LINK_HEADER,
} from "@verbatim/contract";
import {
  INVITE_ACCEPTS_PER_10_MINUTES,
  INVITE_REQUESTS_PER_MINUTE,
  MAX_OPEN_INVITES,
} from "./invites";
import { clientAddress, RateLimiter } from "./rate-limit";
import { ORIGIN, testServer } from "./testing";

const DAY = 86_400_000;
let server: ReturnType<typeof testServer>;
afterEach(() => server?.cleanup());

type Account = { id: string; email: string; cookie: string };
type Extra = { headers?: Record<string, string>; method?: string; json?: unknown };

async function newInvite(admin: Account, body: Record<string, unknown> = {}) {
  const response = await server.request("/api/admin/invites", {
    method: "POST",
    cookie: admin.cookie,
    json: body,
  });
  const invite = AdminInvite.parse(await response.json());
  return { ...invite, code: new URL(invite.url).hash.slice(1) };
}

function viaInvite(code: string, path: string, init: Extra = {}) {
  return server.request(path, { ...init, headers: { ...init.headers, [INVITE_HEADER]: code } });
}

async function info(code: string) {
  return InviteInfo.parse(await (await viaInvite(code, "/api/invite")).json());
}

function accept(code: string, email: string, extra: Extra & { name?: string } = {}) {
  const { name = "小林", ...init } = extra;
  return viaInvite(code, "/api/invite/accept", {
    ...init,
    method: "POST",
    json: { name, email, password: "a-long-enough-password" },
  });
}

async function listed(admin: Account) {
  const response = await server.request("/api/admin/invites", { cookie: admin.cookie });
  return AdminInviteList.parse(await response.json()).invites;
}

function revoke(account: Account, id: string) {
  return server.request(`/api/admin/invites/${id}`, { method: "DELETE", cookie: account.cookie });
}

const errorOf = async (response: Response) => ApiError.parse(await response.json()).error;
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const accounts = () =>
  (server.db.$client.query("SELECT count(*) AS n FROM user").get() as { n: number }).n;

function expire(inviteId: string) {
  server.db.$client.run("UPDATE invites SET expires_at = ? WHERE id = ?", [
    Date.now() - 1000,
    inviteId,
  ]);
}

test("an admin's link lets a friend make an ordinary account and be signed in to it at once", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const invite = await newInvite(admin);
  const before = await info(invite.code);
  const joined = await accept(invite.code, "Lin@Example.test", { name: "  小林  " });
  const body = AcceptInviteResponse.parse(await joined.json());
  const cookie = cookieOf(joined);
  const me = await server.request("/api/me", { cookie });
  const [after] = await listed(admin);
  expect({
    link: [invite.url.startsWith(`${ORIGIN}/join#`), invite.code.length],
    defaults: [invite.maxUses, (Date.parse(invite.expiresAt) - Date.parse(invite.createdAt)) / DAY],
    before,
    joined: joined.status,
    body,
    me: [me.status, Me.parse(await me.json())],
    admin: (await server.request("/api/admin/invites", { cookie })).status,
    after: { state: after?.state, uses: after?.uses, joined: after?.joined },
  }).toEqual({
    link: [true, 43],
    defaults: [10, 7],
    before: { state: "open", inviterName: "P1", expiresAt: invite.expiresAt, deeptutor: false },
    joined: 200,
    body: {
      me: { id: body.me.id, email: "lin@example.test", name: "小林", role: "member" },
      deeptutor: false,
    },
    me: [200, body.me],
    admin: 403,
    after: {
      state: "open",
      uses: 1,
      joined: [{ id: body.me.id, name: "小林", email: "lin@example.test" }],
    },
  });
});

test("a new account continues into DeepTutor when the server is connected to one", async () => {
  server = testServer({
    deeptutor: {
      internalUrl: "http://127.0.0.1:3782",
      publicOrigin: "https://tutor.example.test",
      adminUser: "verbatim",
      adminPassword: "not-used-here",
    },
  });
  const invite = await newInvite(await server.signedIn("admin"));
  const joined = await accept(invite.code, "lin@example.test");
  expect([(await info(invite.code)).deeptutor, (await joined.json()).deeptutor]).toEqual([
    true,
    true,
  ]);
});

test("the code counts only in its own header, never in the address or as a token", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const { code } = await newInvite(admin);
  const unknown = await viaInvite("A".repeat(43), "/api/invite");
  const malformed = await viaInvite(`${code}=`, "/api/invite");
  const statuses = {
    query: (await server.request(`/api/invite?code=${code}&${INVITE_HEADER}=${code}`)).status,
    bearer: (await server.request("/api/invite", { bearer: code })).status,
    otherHeader: (await server.request("/api/invite", { headers: { [UPLOAD_LINK_HEADER]: code } }))
      .status,
    acceptByQuery: (
      await server.request(`/api/invite/accept?${INVITE_HEADER}=${code}`, {
        method: "POST",
        json: { name: "小林", email: "lin@example.test", password: "a-long-enough-password" },
      })
    ).status,
    unknown: unknown.status,
    malformed: malformed.status,
    header: (await viaInvite(code, "/api/invite")).status,
  };
  expect(statuses).toEqual({
    query: 401,
    bearer: 401,
    otherHeader: 401,
    acceptByQuery: 401,
    unknown: 401,
    malformed: 401,
    header: 200,
  });
  // Nothing tells a code that is not a code from one the server does not know.
  expect(await errorOf(malformed)).toEqual(await errorOf(unknown));
  expect(accounts()).toBe(1);
});

test("the code is kept as a hash and a sealed copy, never in the clear", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const invite = await newInvite(admin, { note: "读书会" });
  await info(invite.code);
  await accept(invite.code, "lin@example.test");
  await listed(admin);
  const rows = server.db.$client.query("SELECT code_hash, code_cipher FROM invites").all();
  expect(rows).toEqual([
    {
      code_hash: createHash("sha256").update(invite.code).digest("hex"),
      code_cipher: expect.stringMatching(/^v1\./),
    },
  ]);
  const dump = Buffer.from(server.db.$client.serialize()).toString("latin1");
  expect(dump).toContain("lin@example.test");
  expect(dump).not.toContain(invite.code);
});

test("an email that already has an account is told to sign in, and no place is used", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const invite = await newInvite(admin);
  const taken = await accept(invite.code, admin.email.toUpperCase());
  const [after] = await listed(admin);
  expect({
    status: taken.status,
    error: await errorOf(taken),
    uses: after?.uses,
    joined: after?.joined,
    accounts: accounts(),
  }).toEqual({
    status: 409,
    error: { code: "conflict", message: "这个邮箱已经有账号了，直接登录就行" },
    uses: 0,
    joined: [],
    accounts: 1,
  });
});

test("two people racing for the last place get one account between them", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const invite = await newInvite(admin, { maxUses: 1 });
  const raced = await Promise.all([
    accept(invite.code, "first@example.test"),
    accept(invite.code, "second@example.test"),
  ]);
  const [after] = await listed(admin);
  expect({
    statuses: raced.map((r) => r.status).sort(),
    accounts: accounts(),
    uses: after?.uses,
    joined: after?.joined.length,
    state: after?.state,
  }).toEqual({ statuses: [200, 403], accounts: 2, uses: 1, joined: 1, state: "used_up" });
});

test("two sign-ups with one email at once make one account and use one place", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const invite = await newInvite(admin);
  const raced = await Promise.all([
    accept(invite.code, "lin@example.test"),
    accept(invite.code, "lin@example.test"),
  ]);
  const [after] = await listed(admin);
  expect({
    statuses: raced.map((r) => r.status).sort(),
    accounts: accounts(),
    uses: after?.uses,
    joined: after?.joined.length,
  }).toEqual({ statuses: [200, 409], accounts: 2, uses: 1, joined: 1 });
});

test("an expired, stopped or full invitation still says what it is, and takes nobody", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const expired = await newInvite(admin);
  expire(expired.id);
  const revoked = await newInvite(admin);
  const revoking = [(await revoke(admin, revoked.id)).status, (await revoke(admin, "nope")).status];
  const full = await newInvite(admin, { maxUses: 1 });
  await accept(full.code, "first@example.test");

  const tried: Record<string, unknown> = {};
  for (const [name, invite] of Object.entries({ expired, revoked, full })) {
    const refused = await accept(invite.code, `${name}@example.test`);
    tried[name] = [
      (await info(invite.code)).state,
      refused.status,
      (await errorOf(refused)).message,
    ];
  }
  expect({ revoking, tried, accounts: accounts() }).toEqual({
    revoking: [204, 404],
    tried: {
      expired: ["expired", 403, "这个邀请已经过期了"],
      revoked: ["revoked", 403, "这个邀请已经停用了"],
      full: ["used_up", 403, "这个邀请的名额已经用完了"],
    },
    accounts: 2,
  });
  // A dead link does not say whether an email is known either.
  expect((await accept(expired.code, admin.email)).status).toBe(403);
});

test("an invitation stops working while its maker is disabled or no longer an admin", async () => {
  server = testServer();
  const owner = await server.signedIn("admin");
  const helper = await server.signedIn("admin");
  const invite = await newInvite(helper);
  const change = (body: unknown) =>
    server.request(`/api/admin/users/${helper.id}`, {
      method: "PATCH",
      cookie: owner.cookie,
      json: body,
    });
  const now = async (email: string) => [
    (await info(invite.code)).state,
    (await listed(owner))[0]?.state,
    (await accept(invite.code, email)).status,
  ];
  await change({ disabled: true });
  const disabled = await now("a@example.test");
  await change({ disabled: false, role: "member" });
  const demoted = await now("b@example.test");
  await change({ role: "admin" });
  const restored = await now("c@example.test");
  expect({ disabled, demoted, restored, accounts: accounts() }).toEqual({
    disabled: ["revoked", "revoked", 403],
    demoted: ["revoked", "revoked", 403],
    restored: ["open", "open", 200],
    accounts: 3,
  });
});

test("only admins make, see and stop invitations; every admin sees them all, newest first, link included", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const other = await server.signedIn("admin");
  const member = await server.signedIn("member");
  const first = await newInvite(admin, { maxUses: 3, expiresInDays: 30, note: "  读书会  " });
  // Made a moment apart: two made within one millisecond have no order to speak of.
  server.db.$client.run("UPDATE invites SET created_at = created_at - 1000");
  const second = await newInvite(other);
  const asMember = {
    create: (
      await server.request("/api/admin/invites", {
        method: "POST",
        cookie: member.cookie,
        json: {},
      })
    ).status,
    list: (await server.request("/api/admin/invites", { cookie: member.cookie })).status,
    revoke: (await revoke(member, first.id)).status,
  };
  const seen = await listed(other);
  expect({
    asMember,
    seen: seen.map((i) => [i.url, i.note, i.maxUses, i.state]),
    days: (Date.parse(first.expiresAt) - Date.parse(first.createdAt)) / DAY,
    same: (await listed(admin)).map((i) => i.id),
  }).toEqual({
    asMember: { create: 403, list: 403, revoke: 403 },
    seen: [
      [second.url, null, 10, "open"],
      [first.url, "读书会", 3, "open"],
    ],
    days: 30,
    same: [second.id, first.id],
  });
  expect(second.url).not.toBe(first.url);
  expect([(await revoke(other, first.id)).status, (await info(first.code)).state]).toEqual([
    204,
    "revoked",
  ]);
});

test(`one admin has at most ${MAX_OPEN_INVITES} usable invitations at once; a stopped one makes room`, async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const create = () =>
    server.request("/api/admin/invites", { method: "POST", cookie: admin.cookie, json: {} });
  let last = "";
  for (let i = 0; i < MAX_OPEN_INVITES; i++)
    last = AdminInvite.parse(await (await create()).json()).id;
  const refused = await create();
  await revoke(admin, last);
  expect({
    refused: [refused.status, (await errorOf(refused)).code],
    afterRevoke: (await create()).status,
    otherAdmin: (
      await server.request("/api/admin/invites", {
        method: "POST",
        cookie: (await server.signedIn("admin")).cookie,
        json: {},
      })
    ).status,
  }).toEqual({ refused: [429, "limit_reached"], afterRevoke: 200, otherAdmin: 200 });
});

test("one address gets only so many tries a minute, whatever code it sends; other addresses are unaffected", async () => {
  server = testServer();
  const { code } = await newInvite(await server.signedIn("admin"));
  const from = (address: string) => ({ headers: { "x-real-ip": address } });
  const guesses = new Set<number>();
  for (let i = 0; i < INVITE_REQUESTS_PER_MINUTE; i++) {
    guesses.add((await viaInvite("A".repeat(43), "/api/invite", from("203.0.113.7"))).status);
  }
  const limited = await viaInvite(code, "/api/invite", from("203.0.113.7"));
  expect({
    guesses: [...guesses],
    limited: [limited.status, (await errorOf(limited)).code],
    elsewhere: (await viaInvite(code, "/api/invite", from("203.0.113.8"))).status,
  }).toEqual({ guesses: [401], limited: [429, "limit_reached"], elsewhere: 200 });
});

test("one address gets only so many sign-up attempts in ten minutes", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const { code } = await newInvite(admin);
  const from = (address: string) => ({ headers: { "x-real-ip": address } });
  const attempts = new Set<number>();
  for (let i = 0; i < INVITE_ACCEPTS_PER_10_MINUTES; i++) {
    attempts.add((await accept(code, admin.email, from("203.0.113.7"))).status);
  }
  expect({
    attempts: [...attempts],
    next: (await accept(code, "lin@example.test", from("203.0.113.7"))).status,
    looking: (await viaInvite(code, "/api/invite", from("203.0.113.7"))).status,
    elsewhere: (await accept(code, "lin@example.test", from("203.0.113.8"))).status,
  }).toEqual({ attempts: [409], next: 429, looking: 200, elsewhere: 200 });
});

test("requests are counted per address the proxy saw: an IPv6 network as one, no header as one", () => {
  const key = (address?: string) =>
    clientAddress(new Request(ORIGIN, { headers: address ? { "x-real-ip": address } : {} }));
  expect([
    key("203.0.113.7"),
    key("::ffff:203.0.113.7"),
    key("2001:db8:1:2::1"),
    key("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff"),
    key("2001:db8:1:2:0:0:0:9"),
    key("2001:db8:1:3::1"),
    key("2001:db8::1"),
    key("::1"),
  ]).toEqual([
    "203.0.113.7",
    "203.0.113.7",
    "2001:db8:1:2::/64",
    "2001:db8:1:2::/64",
    "2001:db8:1:2::/64",
    "2001:db8:1:3::/64",
    "2001:db8:0:0::/64",
    "0:0:0:0::/64",
  ]);
  expect(key()).toBe(key(""));
  expect(key()).not.toMatch(/[.:]/);
});

test("the limiter forgets quiet keys without forgetting busy ones", () => {
  let now = 0;
  const limiter = new RateLimiter(1, 1000, () => now);
  expect(limiter.take("busy")).toBe(true);
  now = 500;
  // More keys than it keeps before sweeping; all of them, and "busy", are still inside the window.
  for (let i = 0; i < 10_001; i++) limiter.take(`k${i}`);
  expect([limiter.take("busy"), limiter.take("k0")]).toEqual([false, false]);
  now = 1200;
  expect(limiter.take("busy")).toBe(true);
});
