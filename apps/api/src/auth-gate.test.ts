import { afterEach, expect, test } from "bun:test";
import { AdminUserList } from "@verbatim/contract";
import { session } from "@verbatim/db";
import { testServer } from "./testing";

let server: ReturnType<typeof testServer>;
afterEach(() => server.cleanup());

function signIn(email: string, password: string) {
  return server.request("/api/auth/sign-in/email", { method: "POST", json: { email, password } });
}

async function wrongGuesses(email: string, count: number) {
  for (let i = 0; i < count; i++) {
    expect((await signIn(email, `not-the-password-${i}`)).status).toBe(401);
  }
}

function replace(email: string, password: string, newPassword: string, cookie?: string) {
  return server.request("/api/auth/replace-weak-password", {
    method: "POST",
    json: { email, password, newPassword },
    ...(cookie ? { cookie } : {}),
  });
}

const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;
const sessionsOf = (userId: string) =>
  server.db
    .select()
    .from(session)
    .all()
    .filter((row) => row.userId === userId).length;
const me = (cookie: string) => server.request("/api/me", { cookie });

const WEAK = "12345678.Abc";
const FRESH = "kiwi-lamp-orbit-7";

/**
 * An account whose password was set before passwords were checked: stored past the check, the
 * way it sits in a database from then. `cookie` is a session from before, still good.
 */
async function withOldPassword(password = WEAK) {
  const person = await server.signedIn("member");
  const ctx = await server.auth.$context;
  await ctx.internalAdapter.updatePassword(person.id, await ctx.password.hash(password));
  return { ...person, password };
}

function rename(cookie: string, name: string) {
  return server.request("/api/auth/update-user", { method: "POST", cookie, json: { name } });
}

test("five wrong passwords pause sign-in for that account alone, until an admin resets it", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const member = await server.signedIn("member");
  const other = await server.signedIn("member");
  await wrongGuesses(member.email, 5);

  // The right password is not even looked at now, so a guesser learns nothing from trying on.
  const paused = await signIn(member.email, member.password);
  expect(paused.status).toBe(429);
  expect(Number(paused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(paused.headers.getSetCookie()).toEqual([]);
  expect(((await paused.json()) as { code: string }).code).toBe("TOO_MANY_ATTEMPTS");

  expect((await signIn(other.email, other.password)).status).toBe(200);

  const fresh = "kiwi-lamp-orbit-7";
  const reset = await server.request(`/api/admin/users/${member.id}/password`, {
    method: "POST",
    cookie: admin.cookie,
    json: { password: fresh },
  });
  expect(reset.status).toBe(204);
  expect((await signIn(member.email, fresh)).status).toBe(200);
});

test("the pause cannot be sidestepped by respelling the email, another encoding or a burst", async () => {
  server = testServer();
  const member = await server.signedIn("member");

  // Better Auth would read this form too; only what the gate has judged may reach it.
  const form = await server.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email: member.email, password: member.password }).toString(),
  });
  expect(form.status).toBe(400);
  expect(form.headers.getSetCookie()).toEqual([]);

  const burst = await Promise.all(
    Array.from({ length: 12 }, (_, i) => signIn(` ${member.email.toUpperCase()} `, `guess-${i}`)),
  );
  expect(burst.filter((r) => r.status === 429)).toHaveLength(7);
  expect((await signIn(member.email, member.password)).status).toBe(429);
});

test("signing in starts the count again", async () => {
  server = testServer();
  const member = await server.signedIn("member");
  await wrongGuesses(member.email, 4);
  expect((await signIn(member.email, member.password)).status).toBe(200);
  await wrongGuesses(member.email, 4);
  expect((await signIn(member.email, member.password)).status).toBe(200);
});

test("a password that is easy to guess is refused wherever one is set", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const member = await server.signedIn("member");
  const asAdmin = (path: string, json: unknown) =>
    server.request(path, { method: "POST", cookie: admin.cookie, json });

  const created = await asAdmin("/api/admin/users", {
    email: "new@example.test",
    name: "New",
    password: "12345678.Abc",
  });
  expect(created.status).toBe(400);
  const list = await server.request("/api/admin/users", { cookie: admin.cookie });
  expect(AdminUserList.parse(await list.json()).users).toHaveLength(2);

  // Fine for anyone else, but built on this person's own email.
  const personal = `${member.email.split("@")[0]}-x7k`;
  const reset = await asAdmin(`/api/admin/users/${member.id}/password`, { password: personal });
  expect(reset.status).toBe(400);
  expect((await signIn(member.email, member.password)).status).toBe(200);

  const change = (newPassword: string) =>
    server.request("/api/auth/change-password", {
      method: "POST",
      cookie: member.cookie,
      json: { currentPassword: member.password, newPassword },
    });
  const weak = await change("woaini1314520");
  expect(weak.status).toBe(400);
  expect(((await weak.json()) as { code: string }).code).toBe("PASSWORD_TOO_WEAK");
  expect((await signIn(member.email, member.password)).status).toBe(200);

  expect((await change("kiwi-lamp-orbit-7")).status).toBe(200);
  expect((await signIn(member.email, "kiwi-lamp-orbit-7")).status).toBe(200);
});

test("the right password, when it is easy to guess, signs nobody in", async () => {
  server = testServer();
  const strong = await server.signedIn("member");
  const weak = await withOldPassword();
  server.db.delete(session).run();

  const refused = await signIn(weak.email, weak.password);
  expect(refused.status).toBe(403);
  expect(refused.headers.getSetCookie()).toEqual([]);
  expect(await codeOf(refused)).toBe("PASSWORD_TOO_WEAK");
  // Nothing is left that a cookie could stand for, the one Better Auth made included.
  expect(sessionsOf(weak.id)).toBe(0);

  // Someone whose password is fine signs in as before, and the session they get works.
  const fine = await signIn(strong.email, strong.password);
  const cookie = fine.headers.getSetCookie().map((c) => c.split(";")[0]);
  expect((await me(cookie.join("; "))).status).toBe(200);
});

test("a password is judged at sign-in as its owner's: built on their name, it is refused", async () => {
  server = testServer();
  // Hard to guess for anyone not called Zhangwei.
  const person = await withOldPassword("zhangwei-x7k9");
  expect((await signIn(person.email, person.password)).status).toBe(200);
  await rename(person.cookie, "Zhangwei");
  expect(await codeOf(await signIn(person.email, person.password))).toBe("PASSWORD_TOO_WEAK");
});

test("a weak password still counts as the right one: wrong guesses pause, it clears them", async () => {
  server = testServer();
  const weak = await withOldPassword();
  await wrongGuesses(weak.email, 4);
  expect((await signIn(weak.email, weak.password)).status).toBe(403);
  await wrongGuesses(weak.email, 5);
  expect((await signIn(weak.email, weak.password)).status).toBe(429);
});

test("a weak password is replaced without signing in, and every session from before ends", async () => {
  server = testServer();
  const weak = await withOldPassword();
  // Guesses before the right one are forgotten, or the sign-in that follows would be one too many.
  await wrongGuesses(weak.email, 4);

  const replaced = await replace(` ${weak.email.toUpperCase()} `, weak.password, FRESH);
  expect(replaced.status).toBe(200);
  expect(await replaced.json()).toEqual({ ok: true });
  expect(replaced.headers.getSetCookie()).toEqual([]);

  expect((await me(weak.cookie)).status).toBe(401);
  expect((await signIn(weak.email, weak.password)).status).toBe(401);
  expect((await signIn(weak.email, FRESH)).status).toBe(200);
});

test("replacing takes the current password, and wrong ones count as sign-in guesses do", async () => {
  server = testServer();
  const weak = await withOldPassword();
  for (let i = 0; i < 4; i++) {
    const wrong = await replace(weak.email, `not-the-password-${i}`, FRESH);
    expect(wrong.status).toBe(401);
    expect(await codeOf(wrong)).toBe("INVALID_EMAIL_OR_PASSWORD");
  }
  // One count for both doors: the fifth guess may come through either.
  await wrongGuesses(weak.email, 1);

  const paused = await replace(weak.email, weak.password, FRESH);
  expect(paused.status).toBe(429);
  expect(Number(paused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(await codeOf(paused)).toBe("TOO_MANY_ATTEMPTS");
  // Paused, the right password was not looked at: nothing was replaced.
  expect((await me(weak.cookie)).status).toBe(200);
});

test("a new password that is too weak or too short is refused, and is not a guess", async () => {
  server = testServer();
  const weak = await withOldPassword();
  await rename(weak.cookie, "Zhangwei");
  // One character over the longest password sign-in takes, and nothing predictable in it.
  const tooLong = Array.from(
    crypto.getRandomValues(new Uint8Array(201)),
    (byte) => "abcdefghijkmnpqrstuvwxyz23456789"[byte % 32],
  ).join("");
  // More of these than the guesses an account gets, the current password right or wrong.
  for (const [current, next] of [
    [weak.password, "woaini1314520"],
    ["not-the-password", "woaini1314520"],
    [weak.password, `${weak.email.split("@")[0]}-x7k`],
    [weak.password, "x7k9-m2pq"],
    ["not-the-password", "x7k9-m2pq"],
    [weak.password, tooLong],
    [weak.password, WEAK],
  ] as const) {
    const refused = await replace(weak.email, current, next);
    expect({ next, status: refused.status }).toEqual({ next, status: 400 });
  }
  expect(await codeOf(await replace(weak.email, weak.password, "woaini1314520"))).toBe(
    "PASSWORD_TOO_WEAK",
  );
  // Fine until the name on the account is known, which is only after the current password.
  const personal = await replace(weak.email, weak.password, "zhangwei-x7k9");
  expect(personal.status).toBe(400);
  expect(await codeOf(personal)).toBe("PASSWORD_TOO_WEAK");

  // Nothing above replaced the password, ended the session from before, or left a new one.
  expect((await me(weak.cookie)).status).toBe(200);
  expect(sessionsOf(weak.id)).toBe(1);
  await replace(weak.email, weak.password, FRESH);
  expect((await signIn(weak.email, FRESH)).status).toBe(200);
});

test("a password that is not weak is not replaced here, and its sessions stay", async () => {
  server = testServer();
  const strong = await server.signedIn("member");
  // Asked from a browser that is signed in: the session whose cookie comes along stays too.
  const refused = await replace(strong.email, strong.password, FRESH, strong.cookie);
  expect(refused.status).toBe(400);
  expect(await codeOf(refused)).toBe("VALIDATION_ERROR");
  expect(refused.headers.getSetCookie()).toEqual([]);
  expect((await me(strong.cookie)).status).toBe(200);
  expect(sessionsOf(strong.id)).toBe(1);
});

test("replacing cannot be phrased another way, and tells nothing about who has an account", async () => {
  server = testServer();
  const weak = await withOldPassword();

  const form = await server.request("/api/auth/replace-weak-password", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      email: weak.email,
      password: weak.password,
      newPassword: FRESH,
    }).toString(),
  });
  expect(form.status).toBe(400);

  const answer = async (response: Response) => ({
    status: response.status,
    body: await response.json(),
  });
  const known = await answer(await replace(weak.email, "not-the-password", FRESH));
  const unknown = await answer(await replace("nobody@example.test", "not-the-password", FRESH));
  expect(known.status).toBe(401);
  expect(unknown).toEqual(known);
  for (let i = 0; i < 4; i++) await replace("nobody@example.test", `guess-${i}`, FRESH);
  expect((await replace("nobody@example.test", "guess-5", FRESH)).status).toBe(429);
});

test("a disabled account cannot replace its password", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const weak = await withOldPassword();
  const disable = (disabled: boolean) =>
    server.request(`/api/admin/users/${weak.id}`, {
      method: "PATCH",
      cookie: admin.cookie,
      json: { disabled },
    });
  await disable(true);

  const refused = await replace(weak.email, weak.password, FRESH);
  expect(refused.status).toBe(403);
  expect(await codeOf(refused)).toBe("BANNED_USER");

  // Enabled again, the password is the one from before, and as weak as it was.
  await disable(false);
  expect(await codeOf(await signIn(weak.email, weak.password))).toBe("PASSWORD_TOO_WEAK");
});

test("one address gets only so many password checks a minute from replacing, whoever it names", async () => {
  server = testServer();
  const weak = await withOldPassword();
  const from = (address: string, email: string, password: string) =>
    server.request("/api/auth/replace-weak-password", {
      method: "POST",
      headers: { "x-forwarded-for": address },
      json: { email, password, newPassword: FRESH },
    });
  // Ten different names, so no single account's own count is what stops the eleventh.
  for (let i = 0; i < 10; i++) {
    expect((await from("203.0.113.7", `nobody-${i}@example.com`, "not-the-password")).status).toBe(
      401,
    );
  }
  const refused = await from("203.0.113.7", weak.email, weak.password);
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  // Refused, the right password was not looked at, and the request was no guess at the account.
  expect((await me(weak.cookie)).status).toBe(200);
  await wrongGuesses(weak.email, 4);
  // Someone else's address is not held back by it.
  expect((await from("198.51.100.9", weak.email, weak.password)).status).toBe(200);
});
