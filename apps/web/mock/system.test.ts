// The mock answers 500 when a response breaks the contract, so 200 means every state still fits it.
import { expect, test } from "bun:test";
import type { MediaCleared, MyStorage, SystemStatus, VideoDetail } from "@verbatim/contract";
import { createMockApp } from "./app";
import { seedUsers } from "./fixtures";
import { offsiteStates } from "./system";

const base = "http://mock.test";

test("every off-site backup state reaches the admin page through the contract", async () => {
  const admin = seedUsers().find((u) => u.role === "admin");
  for (const offsite of offsiteStates) {
    const app = createMockApp({ offsite });
    const signIn = await app.fetch(
      new Request(`${base}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: admin?.email, password: admin?.password }),
      }),
    );
    const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const response = await app.fetch(
      new Request(`${base}/api/admin/system`, { headers: { cookie } }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { backups: { offsite: { health: string } } };
    expect(body.backups.offsite.health).toBe(offsite);
  }
});

test("retention and clearing audio answer within the contract and change what the pages read", async () => {
  const people = seedUsers();
  const app = createMockApp();
  const session = async (role: "admin" | "member") => {
    const person = people.find((u) => u.role === role && !u.disabled);
    const signIn = await app.fetch(
      new Request(`${base}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: person?.email, password: person?.password }),
      }),
    );
    const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    return async <T>(method: string, path: string, body?: unknown) => {
      const response = await app.fetch(
        new Request(`${base}${path}`, {
          method,
          headers: { cookie, "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
      );
      return { status: response.status, body: (await response.json()) as T };
    };
  };
  type Status = SystemStatus;
  const admin = await session("admin");
  const member = await session("member");

  const before = (await admin<Status>("GET", "/api/admin/system")).body;
  const over30 = before.audioOlderThan.find((o) => o.days === 30);
  expect(over30?.files).toBeGreaterThan(0);
  const shortened = await admin<Status>("PUT", "/api/admin/settings", { mediaRetentionDays: 30 });
  expect(shortened.status).toBe(200);
  expect(shortened.body.mediaRetentionDays).toBe(30);
  expect(shortened.body.audioOlderThan.find((o) => o.days === 30)?.files).toBe(0);
  expect(shortened.body.storage.audioBytes).toBe(before.storage.audioBytes - (over30?.bytes ?? 0));
  expect((await member<MyStorage>("GET", "/api/me/storage")).body.mediaRetentionDays).toBe(30);
  expect((await member("PUT", "/api/admin/settings", { mediaRetentionDays: null })).status).toBe(
    403,
  );

  const page = (await admin<{ items: { id: string }[] }>("GET", "/api/videos?limit=100")).body;
  const details = await Promise.all(
    page.items.map(async ({ id }) => (await admin<VideoDetail>("GET", `/api/videos/${id}`)).body),
  );
  const withAudio = details.find((v) => v.media.available);
  const busy = details.find((v) =>
    ["queued", "fetching", "transcribing"].includes(v.transcript.state),
  );
  expect((await admin("DELETE", `/api/videos/${busy?.id}/media`)).status).toBe(409);
  const one = await admin<MediaCleared>("DELETE", `/api/videos/${withAudio?.id}/media`);
  expect(one.body).toMatchObject({ files: 1, skipped: 0 });
  expect((await admin<VideoDetail>("GET", `/api/videos/${withAudio?.id}`)).body.media).toEqual({
    available: false,
    expiresAt: null,
  });

  expect((await admin("DELETE", "/api/admin/users/nobody/media")).status).toBe(404);
  expect((await member("DELETE", "/api/admin/media")).status).toBe(403);
  const all = await admin<MediaCleared>("DELETE", "/api/admin/media");
  expect(all.status).toBe(200);
  expect(all.body.skipped).toBeGreaterThan(0);
  const after = (await admin<Status>("GET", "/api/admin/system")).body;
  expect(after.storage.audioBytes).toBe(
    shortened.body.storage.audioBytes - one.body.bytes - all.body.bytes,
  );
  const mine = await member<MediaCleared>("DELETE", "/api/me/media");
  expect(mine.body).toEqual({ files: 0, bytes: 0, skipped: 0 });
});
