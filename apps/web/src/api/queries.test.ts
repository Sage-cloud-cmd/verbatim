import { afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { whoIsSignedIn } from "./queries";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Answers every request with `answer()`, counting them. */
function serve(answer: () => Response | Promise<Response>) {
  const seen: string[] = [];
  globalThis.fetch = (async (input: string) => {
    seen.push(input);
    return answer();
  }) as unknown as typeof fetch;
  return seen;
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const refused = () => json({ error: { code: "unauthorized", message: "请先登录" } }, 401);
const me = { id: "u1", email: "a@verbatim.test", name: "A", role: "member" };

test("a signed-out visitor is asked about once: the login page does not ask again", async () => {
  const seen = serve(refused);
  const client = newClient();
  // The app shell finds nobody signed in and sends the visitor to the login page, which looks too.
  expect(await whoIsSignedIn(client)).toBeNull();
  expect(await whoIsSignedIn(client)).toBeNull();
  expect(seen).toEqual(["/api/me"]);
});

test("after signing in the question is asked afresh", async () => {
  let signedIn = false;
  const seen = serve(() => (signedIn ? json(me) : refused()));
  const client = newClient();
  expect(await whoIsSignedIn(client)).toBeNull();
  signedIn = true;
  client.clear();
  expect(await whoIsSignedIn(client)).toMatchObject({ id: "u1" });
  // Known now: opening further pages does not ask again.
  expect(await whoIsSignedIn(client)).toMatchObject({ id: "u1" });
  expect(seen.length).toBe(2);
});

test("not reaching the server is not the same as being signed out", async () => {
  serve(() => {
    throw new TypeError("Failed to fetch");
  });
  await expect(whoIsSignedIn(newClient())).rejects.toMatchObject({ code: "network" });
});
