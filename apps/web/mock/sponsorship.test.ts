// The mock answers 500 when a response breaks the contract, so 200 means every state still fits it.
import { expect, test } from "bun:test";
import type { ProviderSettings, Sponsorship, VideoDetail, VideoPage } from "@verbatim/contract";
import { meteredSeconds, minutesOf } from "@verbatim/core";
import { createMockApp, sponsorStates } from "./app";
import { seedUsers } from "./fixtures";

const base = "http://mock.test";

function sessions(app: ReturnType<typeof createMockApp>) {
  return async (id: string) => {
    const person = seedUsers().find((u) => u.id === id);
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
}

test("every lending state reaches the admin page and a member's settings through the contract", async () => {
  for (const state of sponsorStates) {
    const signIn = sessions(createMockApp({ sponsor: state }));
    const admin = await signIn("u_admin");
    const member = await signIn("u_member");

    const lending = await admin<Sponsorship>("GET", "/api/admin/sponsorship");
    expect({ state, status: lending.status }).toEqual({ state, status: 200 });
    expect(lending.body.sponsor?.id ?? null).toBe(state === "off" ? null : "u_admin");
    expect((await member("GET", "/api/admin/sponsorship")).status).toBe(403);

    const settings = await member<ProviderSettings>("GET", "/api/settings/providers");
    expect(settings.status).toBe(200);
    const sponsored = settings.body.sponsored;
    expect(sponsored?.slots ?? null).toEqual(state === "off" ? null : ["asr_primary", "llm"]);
    expect(sponsored !== null && sponsored.usedMinutes >= sponsored.monthlyMinutes).toBe(
      state === "used-up",
    );
    // The one who lends is told nothing about being lent to.
    const own = await admin<ProviderSettings>("GET", "/api/settings/providers");
    expect(own.body.sponsored).toBeNull();

    const listed = await member<VideoPage>("GET", "/api/videos?limit=50");
    const ranOut = listed.body.items.filter(
      (v) =>
        v.transcript.state === "failed" && v.transcript.error.code === "sponsor_quota_exceeded",
    );
    expect(ranOut.length).toBe(state === "used-up" ? 1 : 0);
  }
});

test("the simulated worker counts a lent transcription, stops at the allowance, and leaves own keys alone", async () => {
  const app = createMockApp();
  const signIn = sessions(app);
  const admin = await signIn("u_admin");
  const fresh = await signIn("u_fresh");
  const sponsored = async () =>
    (await fresh<ProviderSettings>("GET", "/api/settings/providers")).body.sponsored;
  const lend = (enabled: boolean, monthlyMinutes: number) =>
    admin<Sponsorship>("PUT", "/api/admin/sponsorship", { enabled, monthlyMinutes });
  /** Submits a link and lets the worker run until its transcript settles. */
  const transcribe = async (url: string, retryId?: string) => {
    const id =
      retryId ??
      (await fresh<{ video: { id: string } }>("POST", "/api/videos", { kind: "url", url })).body
        .video.id;
    if (retryId) expect((await fresh("POST", `/api/videos/${id}/retry`)).status).toBe(200);
    for (let i = 0; i < 40; i += 1) {
      app.tick();
      const detail = (await fresh<VideoDetail>("GET", `/api/videos/${id}`)).body;
      if (detail.transcript.state === "ready" || detail.transcript.state === "failed")
        return detail;
    }
    throw new Error("the transcript never settled");
  };

  expect(await sponsored()).toBeNull();
  expect((await lend(true, 30)).body.sponsor).toEqual({ id: "u_admin", name: "站长" });
  expect(await sponsored()).toEqual({
    slots: ["asr_primary", "llm"],
    monthlyMinutes: 30,
    usedMinutes: 0,
  });

  // Mock videos are 6 to 12 minutes long: the first fits 30 minutes and is counted.
  const first = await transcribe("https://media.example.com/first.mp3");
  expect(first.transcript.state).toBe("ready");
  const used = (await sponsored())?.usedMinutes ?? 0;
  expect(used).toBe(minutesOf(meteredSeconds(first.durationMs ?? 0)));
  expect((await lend(true, 30)).body.usage).toEqual([
    { id: "u_fresh", name: "阿青", email: "new@verbatim.test", minutes: used },
  ]);

  // With 10 minutes a month, a second one of at least 6 minutes no longer fits.
  await lend(true, 10);
  const second = await transcribe("https://media.example.com/second.mp3");
  expect(second.transcript).toMatchObject({
    state: "failed",
    error: { code: "sponsor_quota_exceeded" },
  });
  expect((await sponsored())?.usedMinutes).toBe(used);

  // A key of their own for that slot: it is no longer lent, and the same video goes through.
  const saved = await fresh<ProviderSettings>("PUT", "/api/settings/providers/asr_primary", {
    provider: "dashscope",
    baseUrl: null,
    model: "qwen-audio-3.0-asr-flash",
    apiKey: "mock-own-key-1234",
  });
  expect(saved.body.sponsored?.slots).toEqual(["llm"]);
  const again = await transcribe("", second.id);
  expect(again.transcript.state).toBe("ready");
  expect((await sponsored())?.usedMinutes).toBe(used);

  expect((await lend(false, 10)).body.sponsor).toBeNull();
  expect(await sponsored()).toBeNull();
  // Without a speech-recognition key of their own, an admin has nothing to lend.
  await admin("DELETE", "/api/settings/providers/asr_primary");
  expect((await lend(true, 10)).status).toBe(400);
});
