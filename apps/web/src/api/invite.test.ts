import { expect, test } from "bun:test";
import { INVITE_HEADER, type RouteName, routes } from "@verbatim/contract";
import { createMockApp, MOCK_INVITES } from "../../mock/app";
import { ApiError } from "./client";
import { createInviteClient } from "./invite";

type Seen = { url: string; header: string | null; credentials: RequestCredentials | undefined };

/** An invite client talking to the mock API, recording what it sent and the cookie it got back. */
function inviteClient(code: string, app = createMockApp()) {
  const seen: Seen[] = [];
  const got = { cookie: "" };
  const client = createInviteClient(code, async (url, init) => {
    seen.push({
      url,
      header: new Headers(init.headers).get(INVITE_HEADER),
      credentials: init.credentials,
    });
    const response = await app.fetch(new Request(`http://mock.test${url}`, init));
    got.cookie = response.headers.get("set-cookie")?.split(";")[0] ?? got.cookie;
    return response;
  });
  return { client, seen, got, app };
}

const friend = { name: "阿青", email: "Qing@Example.test", password: "a-long-enough-password" };

test("the code travels in its header only, and the reply to joining may sign the browser in", async () => {
  const code = MOCK_INVITES.open;
  const { client, seen, got, app } = inviteClient(code);
  const info = await client("getInvite");
  const joined = await client("acceptInvite", { body: friend });
  expect(seen).toEqual([
    { url: "/api/invite", header: code, credentials: "same-origin" },
    { url: "/api/invite/accept", header: code, credentials: "same-origin" },
  ]);
  expect([info.state, info.inviterName, joined.me.email, joined.me.role]).toEqual([
    "open",
    "站长",
    "qing@example.test",
    "member",
  ]);
  // The mock signs the new account in the way the server does: its cookie is that person.
  const me = await app.fetch(
    new Request("http://mock.test/api/me", { headers: { cookie: got.cookie } }),
  );
  expect([me.status, ((await me.json()) as { id: string }).id]).toEqual([200, joined.me.id]);
});

test("no other route can be called with the code", async () => {
  const { client, seen } = inviteClient(MOCK_INVITES.open);
  const anyRoute = client as unknown as (name: RouteName, args?: unknown) => Promise<unknown>;
  const others = (Object.keys(routes) as RouteName[]).filter(
    (name) => !(["getInvite", "acceptInvite"] as RouteName[]).includes(name),
  );
  for (const name of others) {
    await expect(anyRoute(name, { params: { id: "x", slot: "llm" }, body: {} })).rejects.toThrow(
      "not a join route",
    );
  }
  expect(seen).toEqual([]);
});

test("a code the server does not know is unauthorized; an ended invitation still says what it is and takes nobody", async () => {
  const unknown = inviteClient("x".repeat(43)).client("getInvite");
  await expect(unknown).rejects.toMatchObject({ code: "unauthorized" });
  await expect(unknown).rejects.toBeInstanceOf(ApiError);

  for (const state of ["used_up", "expired", "revoked"] as const) {
    const { client } = inviteClient(MOCK_INVITES[state]);
    expect((await client("getInvite")).state).toBe(state);
    await expect(client("acceptInvite", { body: friend })).rejects.toMatchObject({
      code: "forbidden",
    });
  }
});
