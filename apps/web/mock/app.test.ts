// The mock returns 500 whenever a response fails its contract schema, so "status 200" below
// means "the seeded and simulated data still matches @verbatim/contract".
import { expect, test } from "bun:test";
import { createMockApp } from "./app";
import { seedUsers } from "./fixtures";

const base = "http://mock.test";

async function signedIn() {
  const app = createMockApp();
  const admin = seedUsers().find((u) => u.role === "admin");
  const res = await app.fetch(
    new Request(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: admin?.email, password: admin?.password }),
    }),
  );
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const call = (method: string, path: string, body?: unknown) =>
    app.fetch(
      new Request(`${base}${path}`, {
        method,
        headers: { cookie, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  return { app, call };
}

test("every seeded video reads back through the contract", async () => {
  const { call } = await signedIn();
  for (const path of ["/api/me", "/api/limits", "/api/settings/providers", "/api/tokens"]) {
    expect({ path, status: (await call("GET", path)).status }).toEqual({ path, status: 200 });
  }
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const page = (await (
      await call("GET", `/api/videos?limit=10${cursor ? `&cursor=${cursor}` : ""}`)
    ).json()) as { items: { id: string }[]; nextCursor: string | null };
    ids.push(...page.items.map((v) => v.id));
    cursor = page.nextCursor;
  } while (cursor);
  expect(ids.length).toBeGreaterThan(10);
  for (const id of ids) {
    for (const path of [`/api/videos/${id}`, `/api/videos/${id}/transcript`]) {
      expect({ path, status: (await call("GET", path)).status }).toEqual({ path, status: 200 });
    }
    const notes = await call("GET", `/api/videos/${id}/notes`);
    expect([200, 404]).toContain(notes.status);
  }
  expect((await call("GET", "/api/search?q=%E7%89%B9%E5%BE%81")).status).toBe(200);
  expect((await call("GET", "/api/admin/users")).status).toBe(200);
});

test("the simulated worker moves a new video through every state within the contract", async () => {
  const { app, call } = await signedIn();
  const created = await call("POST", "/api/videos", {
    kind: "url",
    url: "https://media.example.com/new-talk.mp3",
  });
  expect(created.status).toBe(200);
  const { video } = (await created.json()) as { video: { id: string } };
  const seen = new Set<string>();
  for (let i = 0; i < 80; i += 1) {
    app.tick();
    const res = await call("GET", `/api/videos/${video.id}`);
    expect(res.status).toBe(200);
    const detail = (await res.json()) as {
      transcript: { state: string };
      notes: { state: string };
    };
    seen.add(`${detail.transcript.state}/${detail.notes.state}`);
    if (detail.notes.state === "ready") break;
  }
  expect(seen).toContain("transcribing/waiting");
  expect(seen).toContain("ready/generating");
  expect(seen).toContain("ready/ready");
});
