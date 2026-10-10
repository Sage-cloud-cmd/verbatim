import { afterEach, expect, test } from "bun:test";
import { AdminUserList } from "@verbatim/contract";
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
