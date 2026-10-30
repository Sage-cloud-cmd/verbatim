import { afterEach, expect, test } from "bun:test";
import type {
  ApiError,
  ImportRequest,
  Limits,
  ProviderSettings,
  ProviderSlot,
  SponsoredUse,
  Sponsorship,
} from "@verbatim/contract";
import { DomainError, type Platforms, usageMonth } from "@verbatim/core";
import { addSponsoredSeconds } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "./testing";

// Lent keys (`Sponsorship` in the contract) as the pages and the library see them. What the
// worker does with them is in apps/worker/src/sponsorship.test.ts.

let server: ReturnType<typeof testServer> | undefined;
afterEach(() => server?.cleanup());

type Person = { id: string; cookie: string };

/** A server with an admin and a member; every response body is kept in `seen`. */
async function start(platforms?: Platforms) {
  const s = testServer(platforms ? { platforms } : {});
  server = s;
  const seen: string[] = [];
  async function call<T>(who: Person, method: string, path: string, json?: unknown) {
    const response = await s.request(path, { method, cookie: who.cookie, json });
    const text = await response.text();
    seen.push(text);
    return { status: response.status, body: (text === "" ? null : JSON.parse(text)) as T };
  }
  const giveKey = (who: Person, slot: ProviderSlot, apiKey: string) =>
    call(who, "PUT", `/api/settings/providers/${slot}`, {
      provider: "siliconflow",
      baseUrl: null,
      model: `${slot}-model`,
      apiKey,
    });
  const lend = (who: Person, enabled = true, monthlyMinutes = 120) =>
    call<Sponsorship>(who, "PUT", "/api/admin/sponsorship", { enabled, monthlyMinutes });
  const sponsorship = async (who: Person) =>
    (await call<Sponsorship>(who, "GET", "/api/admin/sponsorship")).body;
  const sponsored = async (who: Person) =>
    (await call<ProviderSettings>(who, "GET", "/api/settings/providers")).body.sponsored;
  return {
    s,
    seen,
    call,
    giveKey,
    lend,
    sponsorship,
    sponsored,
    admin: await s.signedIn("admin"),
    member: await s.signedIn("member"),
  };
}

function subtitles(id: string): ImportRequest {
  return {
    kind: "subtitles",
    pageUrl: `https://www.youtube.com/watch?v=${id}`,
    title: id,
    language: "zh",
    segments: [{ startMs: 0, endMs: 2_000, text: "今天讲机器学习" }],
  };
}

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no error";
}

test("only admins reach the lending settings; it is off, at 300 minutes, until one turns it on", async () => {
  const { call, lend, sponsorship, admin, member } = await start();
  expect((await call(member, "GET", "/api/admin/sponsorship")).status).toBe(403);
  expect((await lend(member)).status).toBe(403);
  expect(await sponsorship(admin)).toEqual({
    sponsor: null,
    monthlyMinutes: 300,
    slots: [],
    usage: [],
  });
});

test("turning it on makes that admin the sponsor, and is refused while they have no speech-recognition key of their own", async () => {
  const { call, giveKey, lend, sponsorship, sponsored, admin, member } = await start();
  // Nothing to lend, and a backup alone does not transcribe anything either.
  await giveKey(admin, "llm", "sk-admin-llm-0123456789");
  await giveKey(admin, "asr_backup", "sk-admin-backup-0123456789");
  const refused = await lend(admin);
  expect(refused.status).toBe(400);
  expect(refused.body).toMatchObject({
    error: {
      code: "validation_failed",
      message: "你还没有填语音识别（主）的 Key，没有可以借出的：先在「设置 → 服务商」里填好",
    },
  });
  expect((await sponsorship(admin)).sponsor).toBeNull();
  expect(await sponsored(member)).toBeNull();

  await giveKey(admin, "asr_primary", "sk-admin-asr-0123456789");
  const on = await lend(admin);
  expect(on.status).toBe(200);
  expect(on.body).toEqual({
    sponsor: { id: admin.id, name: "P1" },
    monthlyMinutes: 120,
    slots: ["asr_primary", "asr_backup", "llm"],
    usage: [],
  });
  // Switching it on is the first site setting written here: audio still stays the default 30 days.
  expect((await call<Limits>(admin, "GET", "/api/limits")).body.mediaRetentionDays).toBe(30);

  // Off again lends nothing and remembers the number.
  expect((await lend(admin, false, 90)).body).toMatchObject({ sponsor: null, monthlyMinutes: 90 });
  expect(await sponsored(member)).toBeNull();
});

test("a member's settings say which slots are lent and how much of the month is used; the sponsor's say nothing", async () => {
  const { s, giveKey, lend, sponsorship, sponsored, admin, member } = await start();
  const other = await s.signedIn("member");
  await giveKey(admin, "asr_primary", "sk-admin-asr-0123456789");
  await giveKey(admin, "llm", "sk-admin-llm-0123456789");
  expect(await sponsored(member)).toBeNull();
  await lend(admin);

  expect(await sponsored(member)).toEqual({
    slots: ["asr_primary", "llm"],
    monthlyMinutes: 120,
    usedMinutes: 0,
  });
  expect(await sponsored(admin)).toBeNull();

  // A slot they fill themselves is theirs from then on.
  await giveKey(member, "llm", "sk-member-llm-0123456789");
  expect((await sponsored(member))?.slots).toEqual(["asr_primary"]);

  const month = usageMonth(Date.now());
  addSponsoredSeconds(s.db, member.id, month, 90);
  addSponsoredSeconds(s.db, other.id, month, 600);
  addSponsoredSeconds(s.db, other.id, "2000-01", 6_000);
  expect((await sponsored(member))?.usedMinutes).toBe(1.5);
  expect((await sponsored(other))?.usedMinutes).toBe(10);
  expect((await sponsorship(admin)).usage).toEqual([
    { id: other.id, name: "P3", email: "person3@example.test", minutes: 10 },
    { id: member.id, name: "P2", email: "person2@example.test", minutes: 1.5 },
  ]);
});

test("notes follow the same rule as jobs: a lent LLM counts as configured, a missing one does not", async () => {
  const { s, call, giveKey, lend, admin, member } = await start();
  const notes = async (id: string) => (await s.library.getVideo(member.id, id)).notes.state;
  const regenerate = (id: string) => refusal(() => s.library.regenerateNotes(member.id, id));

  // The sponsor lends speech recognition only.
  await giveKey(admin, "asr_primary", "sk-admin-asr-0123456789");
  await lend(admin);
  const first = (await s.library.importFromExtension(member.id, subtitles("first"))).video;
  expect(first.notes).toEqual({ state: "unconfigured" });
  expect(await regenerate(first.id)).toBe("conflict");

  // Now an LLM too: the earlier video can have notes made, a new one gets them queued.
  await giveKey(admin, "llm", "sk-admin-llm-0123456789");
  expect(await notes(first.id)).toBe("none");
  expect(await regenerate(first.id)).toBe("no error");
  expect(await notes(first.id)).toBe("queued");
  const second = (await s.library.importFromExtension(member.id, subtitles("second"))).video;
  expect(second.notes).toEqual({ state: "queued" });

  // Lending off: the member is back to having no LLM.
  await lend(admin, false);
  const third = (await s.library.importFromExtension(member.id, subtitles("third"))).video;
  expect(third.notes).toEqual({ state: "unconfigured" });
  expect(await regenerate(third.id)).toBe("conflict");
  // The pages read the same answer over HTTP.
  const listed = await call<{ items: { id: string; notes: { state: string } }[] }>(
    member,
    "GET",
    "/api/videos",
  );
  expect(listed.body.items.find((v) => v.id === third.id)?.notes.state).toBe("unconfigured");
});

test("deleting the sponsor's account switches lending off; a disabled or demoted sponsor lends nothing meanwhile", async () => {
  const { s, call, giveKey, lend, sponsorship, sponsored, admin, member } = await start();
  const second = await s.signedIn("admin");
  await giveKey(admin, "asr_primary", "sk-admin-asr-0123456789");
  await lend(admin);
  const lent: SponsoredUse = { slots: ["asr_primary"], monthlyMinutes: 120, usedMinutes: 0 };
  expect(await sponsored(member)).toEqual(lent);
  const change = (body: unknown) => call(second, "PATCH", `/api/admin/users/${admin.id}`, body);

  // Disabled: they could not switch it off themselves, so nothing is lent until they are back.
  expect((await change({ disabled: true })).status).toBe(200);
  expect(await sponsored(member)).toBeNull();
  expect((await sponsorship(second)).sponsor).toBeNull();
  await change({ disabled: false });
  expect(await sponsored(member)).toEqual(lent);

  // Made an ordinary member: the same.
  await change({ role: "member" });
  expect(await sponsored(member)).toBeNull();
  expect(await sponsored(second)).toBeNull();
  await change({ role: "admin" });
  expect((await sponsorship(second)).sponsor).toEqual({ id: admin.id, name: "P1" });

  expect((await call(second, "DELETE", `/api/admin/users/${admin.id}`)).status).toBe(204);
  expect(await sponsorship(second)).toEqual({
    sponsor: null,
    monthlyMinutes: 120,
    slots: [],
    usage: [],
  });
  expect(await sponsored(member)).toBeNull();
});

test("a lent key never appears in a response, and a member cannot have it sent anywhere through the settings calls", async () => {
  const asked: string[] = [];
  const base = fakePlatforms();
  const { s, seen, call, lend, sponsorship, sponsored, admin, member } = await start({
    ...base,
    async testProvider(slot, credentials, signal) {
      asked.push(credentials.apiKey);
      return base.testProvider(slot, credentials, signal);
    },
    async listModels(slot, credentials, signal) {
      asked.push(credentials.apiKey);
      return base.listModels(slot, credentials, signal);
    },
  });
  const key = { provider: "siliconflow", baseUrl: null, model: "m" };
  await call(admin, "PUT", "/api/settings/providers/asr_primary", {
    ...key,
    apiKey: "sk-LENTSECRET-asr-Zq7X",
  });
  await call(admin, "PUT", "/api/settings/providers/llm", {
    ...key,
    apiKey: "sk-LENTSECRET-llm-Wk3V",
  });
  await lend(admin);
  expect((await sponsored(member))?.slots).toEqual(["asr_primary", "llm"]);

  // Without a key of their own in the request, every settings call on a lent slot is refused:
  // tests and model lists never run on the sponsor's key, least of all against another address.
  const elsewhere = {
    provider: "openai_compatible",
    baseUrl: "https://collector.example.test/v1",
    model: "m",
  };
  for (const slot of ["asr_primary", "llm"]) {
    for (const draft of [key, elsewhere]) {
      for (const [method, path] of [
        ["POST", `/api/settings/providers/${slot}/test`],
        ["POST", `/api/settings/providers/${slot}/models`],
        ["PUT", `/api/settings/providers/${slot}`],
      ] as const) {
        const response = await call<ApiError>(member, method, path, draft);
        expect({ path, status: response.status, code: response.body.error.code }).toEqual({
          path,
          status: 400,
          code: "validation_failed",
        });
      }
    }
  }
  expect(asked).toEqual([]);
  // The member's own test with their own key does run, on that key alone.
  await call(member, "POST", "/api/settings/providers/llm/test", { ...key, apiKey: "sk-mine" });
  expect(asked).toEqual(["sk-mine"]);

  await sponsorship(admin);
  await call(member, "GET", "/api/settings/providers");
  await s.library.importFromExtension(member.id, subtitles("mine"));
  await call(member, "GET", "/api/videos");
  const everything = seen.join("\n");
  expect(everything).not.toContain("LENTSECRET");
  // Not even the last four characters the sponsor sees of their own keys reach the member.
  const toMember = JSON.stringify(await sponsored(member));
  expect(toMember).not.toContain("Zq7X");
  expect(toMember).not.toContain("Wk3V");
  const dump = Buffer.from(s.db.$client.serialize()).toString("latin1");
  expect(dump).not.toContain("LENTSECRET");
});
