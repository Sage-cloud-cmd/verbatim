import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import { saveProviderRow } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "./testing";

let server: ReturnType<typeof testServer> | undefined;
afterEach(() => {
  server?.cleanup();
  mock.restore();
});

const BAILIAN = "sk-BAILIAN-secret-0123456789ab";
const BACKUP = "sk-BACKUP-secret-0123456789cd";
const GATEWAY = "sk-GATEWAY-secret-0123456789ef";
const bailian = { provider: "dashscope", baseUrl: null, model: "qwen-plus" };
const gateway = {
  provider: "openai_compatible",
  baseUrl: "https://gateway.example.test/v1",
  model: "gpt-x",
};

/**
 * A server whose calls to providers are noted instead of made: `calls` is who would have been
 * called, with which key. `said` is everything a person got back, error bodies included.
 */
function recording() {
  const calls: Credentials[] = [];
  const api = testServer({
    platforms: fakePlatforms({
      async testProvider(_slot, credentials) {
        calls.push(credentials);
        return { ok: true, modelMissing: false };
      },
      async listModels(_slot, credentials) {
        calls.push(credentials);
        return { ok: true, models: [], filtered: false };
      },
    }),
  });
  server = api;
  const said: string[] = [];
  /** One person's requests to their provider settings. */
  const as =
    (person: { cookie: string }) => async (method: string, path: string, json?: unknown) => {
      const response = await api.request(`/api/settings/providers${path}`, {
        method,
        cookie: person.cookie,
        json,
      });
      const text = await response.text();
      said.push(text);
      return { status: response.status, body: text === "" ? null : JSON.parse(text) };
    };
  return { api, calls, said, as };
}

test("a vendor's key stored in one slot serves a draft for the same vendor in another, and is saved there", async () => {
  const logged = spyOn(console, "error");
  const { api, calls, said, as } = recording();
  const alice = as(await api.signedIn());
  await alice("PUT", "/asr_primary", {
    ...bailian,
    model: "qwen-audio-3.1-asr-flash",
    apiKey: BAILIAN,
  });
  const borrowing = { ...bailian, keyFrom: "asr_primary" };

  expect((await alice("POST", "/llm/test", borrowing)).body).toEqual({
    ok: true,
    modelMissing: false,
  });
  const { model: _none, ...withoutModel } = borrowing;
  expect((await alice("POST", "/llm/models", withoutModel)).status).toBe(200);
  expect(calls).toEqual([
    { provider: "dashscope", baseUrl: null, model: "qwen-plus", apiKey: BAILIAN },
    { provider: "dashscope", baseUrl: null, model: "", apiKey: BAILIAN },
  ]);

  const saved = await alice("PUT", "/llm", borrowing);
  expect(saved.status).toBe(200);
  expect(
    saved.body.slots.map((s: { slot: string; keyHint: string }) => [s.slot, s.keyHint]),
  ).toEqual([
    ["asr_primary", "89ab"],
    ["llm", "89ab"],
  ]);
  // The new slot holds the key itself, sealed for its own row: it opens there, and still does
  // once the slot it came from is gone.
  await alice("DELETE", "/asr_primary");
  expect((await alice("POST", "/llm/test", bailian)).status).toBe(200);
  expect(calls[2]?.apiKey).toBe(BAILIAN);

  // One refusal on the way, so an error is among the answers. Nowhere is the key in the clear:
  // not in the database, not in anything answered, not in the log.
  expect((await alice("POST", "/asr_backup/test", borrowing)).status).toBe(400);
  const dump = Buffer.from(api.db.$client.serialize()).toString("latin1");
  expect(dump).not.toContain("secret");
  expect(said.join("\n")).not.toContain("secret");
  expect(JSON.stringify(logged.mock.calls)).not.toContain("secret");
});

test("the key is the typed one, else the slot's own, else the named slot's, else there is none", async () => {
  const { api, calls, as } = recording();
  const alice = as(await api.signedIn());
  await alice("PUT", "/asr_primary", { ...bailian, apiKey: BAILIAN });
  await alice("PUT", "/asr_backup", { ...bailian, apiKey: BACKUP });
  await alice("PUT", "/llm", { ...gateway, apiKey: GATEWAY });
  const borrowing = { ...bailian, keyFrom: "asr_primary" };

  await alice("POST", "/asr_backup/test", { ...borrowing, apiKey: "sk-typed-0123456789" });
  await alice("POST", "/asr_backup/test", borrowing);
  // The LLM slot's own key is for the gateway, not for this vendor.
  await alice("POST", "/llm/test", borrowing);
  expect(calls.map((c) => c.apiKey)).toEqual(["sk-typed-0123456789", BACKUP, BAILIAN]);

  const none = await alice("POST", "/llm/test", bailian);
  expect([none.status, none.body.error.message]).toEqual([400, "请填写 Key"]);
  expect(calls).toHaveLength(3);

  // Saved over the gateway's setting, the slot holds the vendor's key and not the gateway's.
  await alice("PUT", "/llm", borrowing);
  await alice("POST", "/llm/test", bailian);
  expect(calls[3]?.apiKey).toBe(BAILIAN);
});

test("a key is not borrowed for another vendor or another address, and nothing is called or saved", async () => {
  const { api, calls, as } = recording();
  const alice = as(await api.signedIn());
  await alice("PUT", "/asr_primary", { ...gateway, apiKey: GATEWAY });
  const from = { keyFrom: "asr_primary" };
  const drafts = [
    { ...gateway, ...from, baseUrl: "https://evil.example.test/v1" },
    { ...gateway, ...from, baseUrl: "https://gateway.example.test/v2" },
    { ...bailian, ...from },
    // A slot with nothing in it.
    { ...gateway, keyFrom: "asr_backup" },
  ];
  for (const draft of drafts) {
    const { model: _none, ...withoutModel } = draft;
    const answers = [
      await alice("POST", "/llm/test", draft),
      await alice("POST", "/llm/models", withoutModel),
      await alice("PUT", "/llm", draft),
    ];
    expect([draft.baseUrl, draft.keyFrom, ...answers.map((a) => a.status)]).toEqual([
      draft.baseUrl,
      draft.keyFrom,
      400,
      400,
      400,
    ]);
  }
  expect(calls).toEqual([]);
  const listed = await alice("GET", "");
  expect(listed.body.slots.map((s: { slot: string }) => s.slot)).toEqual(["asr_primary"]);
});

test("a slot named in a draft is the caller's own, never another person's", async () => {
  const { api, calls, as } = recording();
  const bob = as(await api.signedIn());
  await bob("PUT", "/asr_primary", { ...bailian, apiKey: BAILIAN });
  const alice = as(await api.signedIn());
  const borrowing = { ...bailian, keyFrom: "asr_primary" };

  expect((await alice("POST", "/llm/test", borrowing)).status).toBe(400);
  expect((await alice("PUT", "/llm", borrowing)).status).toBe(400);
  expect(calls).toEqual([]);
  expect((await alice("GET", "")).body).toEqual({ slots: [] });
});

test("telling who speaks when is kept only for 百炼's speech slots, and is off unless asked for", async () => {
  const { api, as } = recording();
  const alice = as(await api.signedIn());
  const speakersOf = (body: { slots: { slot: string; speakers: boolean }[] }) =>
    Object.fromEntries(body.slots.map((s) => [s.slot, s.speakers]));

  await alice("PUT", "/asr_primary", { ...bailian, apiKey: BAILIAN });
  await alice("PUT", "/asr_backup", { ...gateway, apiKey: GATEWAY, speakers: true });
  const saved = await alice("PUT", "/llm", { ...bailian, apiKey: BAILIAN, speakers: true });
  expect(speakersOf(saved.body)).toEqual({ asr_primary: false, asr_backup: false, llm: false });

  const turnedOn = await alice("PUT", "/asr_primary", { ...bailian, speakers: true });
  expect(speakersOf(turnedOn.body).asr_primary).toBe(true);
  // Saved again without saying so: off again.
  const again = await alice("PUT", "/asr_primary", bailian);
  expect(speakersOf(again.body).asr_primary).toBe(false);
});

test("调换先后 trades the two speech slots with their keys, and needs both", async () => {
  const { api, calls, said, as } = recording();
  const alice = as(await api.signedIn());
  await alice("PUT", "/asr_primary", { ...bailian, apiKey: BAILIAN });
  expect((await alice("POST", "/swap-speech")).status).toBe(400);

  await alice("PUT", "/asr_backup", { ...gateway, apiKey: GATEWAY });
  const swapped = await alice("POST", "/swap-speech");
  expect(swapped.status).toBe(200);
  expect(
    swapped.body.slots.map((s: { slot: string; provider: string }) => [s.slot, s.provider]),
  ).toEqual([
    ["asr_primary", "openai_compatible"],
    ["asr_backup", "dashscope"],
  ]);

  // Each key moved with its setting and still opens on the slot it landed in.
  await alice("POST", "/asr_primary/test", gateway);
  await alice("POST", "/asr_backup/test", bailian);
  expect(calls.map((c) => c.apiKey)).toEqual([GATEWAY, BAILIAN]);
  expect(said.join("\n")).not.toContain(GATEWAY);
  expect(said.join("\n")).not.toContain(BAILIAN);
});

test("deleting 先用 moves the stored 兜底 up, key and all; deleting 兜底 leaves 先用 alone", async () => {
  const { api, calls, as } = recording();
  const alice = as(await api.signedIn());
  await alice("PUT", "/asr_primary", { ...bailian, apiKey: BAILIAN });
  await alice("PUT", "/asr_backup", { ...gateway, apiKey: GATEWAY });

  const left = await alice("DELETE", "/asr_primary");
  expect(
    left.body.slots.map((s: { slot: string; keyHint: string }) => [s.slot, s.keyHint]),
  ).toEqual([["asr_primary", GATEWAY.slice(-4)]]);
  await alice("POST", "/asr_primary/test", gateway);
  expect(calls.map((c) => c.apiKey)).toEqual([GATEWAY]);

  await alice("PUT", "/asr_backup", { ...bailian, apiKey: BACKUP });
  const kept = await alice("DELETE", "/asr_backup");
  expect(kept.body.slots.map((s: { slot: string }) => s.slot)).toEqual(["asr_primary"]);
});

test("a 兜底 stored without a 先用 is read as the 先用, key and all", async () => {
  const { api, calls, as } = recording();
  const alice = as(await api.signedIn());
  // Stored before deleting 先用 moved the 兜底 up.
  await alice("PUT", "/asr_backup", { ...gateway, apiKey: GATEWAY });
  const read = await alice("GET", "");
  expect(read.body.slots.map((s: { slot: string }) => s.slot)).toEqual(["asr_primary"]);
  await alice("POST", "/asr_primary/test", gateway);
  expect(calls.map((c) => c.apiKey)).toEqual([GATEWAY]);
});

test("a speech-only provider is refused for the notes slot, and nothing is called or saved", async () => {
  const { api, calls, as } = recording();
  const alice = as(await api.signedIn());
  const volc = { provider: "volcengine_speech", baseUrl: null, model: "bigmodel-flash" };
  for (const [method, path] of [
    ["PUT", "/llm"],
    ["POST", "/llm/test"],
  ] as const) {
    const answer = await alice(method, path, { ...volc, apiKey: BAILIAN });
    expect(answer.status).toBe(400);
  }
  expect(calls).toEqual([]);
  expect((await alice("GET", "")).body.slots).toEqual([]);
  expect((await alice("PUT", "/asr_primary", { ...volc, apiKey: BAILIAN })).status).toBe(200);
});

test("a lone 兜底 whose key no longer opens leaves the page readable, as it is", async () => {
  const { api, as } = recording();
  const person = await api.signedIn();
  const alice = as(person);
  // Stored before deleting 先用 moved the 兜底 up, sealed under a secret the server no longer has.
  saveProviderRow(api.db, {
    userId: person.id,
    slot: "asr_backup",
    provider: "siliconflow",
    baseUrl: null,
    model: "m",
    apiKeyCipher: "broken",
    keyHint: "",
    updatedAt: new Date(),
  });
  const read = await alice("GET", "");
  expect(read.status).toBe(200);
  expect(read.body.slots.map((s: { slot: string }) => s.slot)).toEqual(["asr_backup"]);
});
