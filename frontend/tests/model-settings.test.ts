import assert from "node:assert/strict";
import { test } from "node:test";
import { presetDraft, draftFromMeta, keyPlaceholder, draftProblem, keyHelpUrl, recommendedModels, savedKeyReusable } from "../src/dialogs/modelSettings.ts";
import { aiHeaders, hasLegacyAIConfig, syncLegacyAIConfig } from "../src/api/ai.ts";
import type { CurrentUser } from "../src/api/session.ts";
const meta = { provider: "openai_compatible", base_url: "https://example.com/v1", model: "test", key_hint: "1234", usable: true };
test("provider presets set correct endpoint/model and never carry a key", () => {
  assert.deepEqual(presetDraft("dashscope"), { provider: "dashscope", base_url: "https://dashscope.aliyuncs.com", model: "qwen-audio-3.0-asr-flash", key: "" });
  assert.deepEqual(presetDraft("siliconflow"), { provider: "openai_compatible", base_url: "https://api.siliconflow.cn/v1", model: "Qwen/Qwen3-ASR-1.7B", key: "" });
  assert.deepEqual(presetDraft("custom"), { provider: "openai_compatible", base_url: "", model: "", key: "" });
  assert.deepEqual(presetDraft("siliconflow", "ai"), { provider: "openai_compatible", base_url: "https://api.siliconflow.cn/v1", model: "", key: "" });
  assert.equal(draftFromMeta(null, "asr_backup").model, "Qwen/Qwen3-ASR-1.7B");
  assert.equal(draftFromMeta(null, "asr_primary").provider, "dashscope");
  assert.equal(recommendedModels("asr_primary", presetDraft("dashscope"))[0]?.note, "英文术语最准");
  assert.equal(keyHelpUrl(presetDraft("bailian", "ai"), "ai")?.includes("aliyun.com"), true);
});
test("saved key is never prefilled; only final four hint characters appear", () => {
  assert.deepEqual(draftFromMeta(meta), { provider: meta.provider, base_url: meta.base_url, model: meta.model, key: "" });
  assert.equal(keyPlaceholder({ ...meta, key_hint: "prefix1234" }), "已保存 ····1234");
  assert.equal(keyPlaceholder({ ...meta, usable: false }), "已保存的 Key 不可用，请重新填写");
});
test("blank key preserves usable configuration, but new or undecryptable keys are required", () => {
  const draft = draftFromMeta(meta);
  assert.equal(draftProblem(draft, meta), null);
  assert.ok(draftProblem(draft, null));
  assert.ok(draftProblem(draft, { ...meta, usable: false }));
});
test("legacy migration is explicit, scoped, server-empty only and removes local copy only after success", async () => {
  const storage = new Map<string, string>();
  const user = { id: "a", role: "user" } as CurrentUser;
  storage.set("vt_ai_config:a", JSON.stringify({ key: "test-fixture", base_url: "https://example.com/v1", model: "test" }));
  storage.set("vt_ai_config:b", "other-user");
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let saved = false;
  let rejectSave = false;
  let serverOccupied = false;
  let writes = 0;
  Object.assign(globalThis, { window: { localStorage: { getItem: (key: string) => storage.get(key) ?? null, removeItem: (key: string) => storage.delete(key) } } });
  globalThis.fetch = async (_path, init) => {
    if (init?.method === "PUT") {
      writes++;
      assert.equal(storage.has("vt_ai_config:a"), true);
      if (rejectSave) return new Response('{"detail":"rejected"}', { status: 400 });
      saved = true;
      return new Response('{}');
    }
    return new Response(JSON.stringify({ ai: serverOccupied ? meta : null }));
  };
  try {
    assert.equal(hasLegacyAIConfig(user), true);
    assert.deepEqual(aiHeaders(user), {});
    assert.equal(writes, 0);
    serverOccupied = true;
    await assert.rejects(syncLegacyAIConfig(user));
    assert.equal(writes, 0);
    serverOccupied = false; rejectSave = true;
    await assert.rejects(syncLegacyAIConfig(user));
    assert.equal(storage.has("vt_ai_config:a"), true);
    rejectSave = false;
    await syncLegacyAIConfig(user);
    assert.equal(saved, true);
    assert.equal(storage.has("vt_ai_config:a"), false);
    assert.equal(storage.get("vt_ai_config:b"), "other-user");
  } finally { globalThis.fetch = previousFetch; Object.assign(globalThis, { window: previousWindow }); }
});

test("model probe errors expose only classified reason and safe code", async () => {
  const { testModelSettings } = await import("../src/api/modelSettings.ts");
  const previous = globalThis.fetch;
  try {
    for (const code of ["insufficient_quota", "402", "https://private.example"] ) {
      globalThis.fetch = async () => new Response(JSON.stringify({ detail: { kind: "billing", code, message: "upstream-private-text" } }), { status: 502 });
      assert.deepEqual(await testModelSettings("ai", draftFromMeta(meta)), { ok: false, kind: "billing", ...(code.startsWith("https:") ? {} : { code }) });
    }
  }
  finally { globalThis.fetch = previous; }
});

test("dirty settings need two close attempts and cannot close during a request", async () => {
  const { modelCloseAction } = await import("../src/dialogs/modelSettings.ts");
  assert.equal(modelCloseAction(true, false, false), "arm");
  assert.equal(modelCloseAction(true, true, false), "close");
  assert.equal(modelCloseAction(false, false, false), "close");
  assert.equal(modelCloseAction(true, true, true), "close");
});

test("slot operations use current-user endpoints and JSON bodies without credential headers", async () => {
  const { saveModelSettings, deleteModelSettings, testModelSettings, listModelSettings } = await import("../src/api/modelSettings.ts");
  const previous = globalThis.fetch;
  const calls: Array<{ path: string; method: string; body: unknown; headers: unknown }> = [];
  globalThis.fetch = async (path, init) => {
    calls.push({ path: String(path), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null, headers: init?.headers ?? {} });
    return new Response('{"ok":true}');
  };
  try {
    const draft = { ...draftFromMeta(meta), key: "fixture-key" };
    await saveModelSettings("asr_primary", draft);
    await testModelSettings("ai", draft);
    await listModelSettings("asr_backup", draft);
    await deleteModelSettings("asr_backup");
    assert.deepEqual(calls, [
      { path: "/api/me/model-settings/asr_primary", method: "PUT", body: draft, headers: { "Content-Type": "application/json" } },
      { path: "/api/me/model-settings/ai/test", method: "POST", body: draft, headers: { "Content-Type": "application/json" } },
      { path: "/api/me/model-settings/asr_backup/models", method: "POST", body: draft, headers: { "Content-Type": "application/json" } },
      { path: "/api/me/model-settings/asr_backup", method: "DELETE", body: null, headers: {} },
    ]);
  } finally { globalThis.fetch = previous; }
});

test("saved key reuse requires the same provider and endpoint", () => {
  assert.equal(savedKeyReusable(draftFromMeta(meta), meta), true);
  assert.equal(savedKeyReusable({ ...draftFromMeta(meta), base_url: "https://other.example/v1" }, meta), false);
  assert.equal(savedKeyReusable({ ...draftFromMeta(meta), provider: "dashscope" }, meta), false);
});
test("legacy sync fills the old server defaults for a blank endpoint and model", async () => {
  const storage = new Map<string, string>([["vt_ai_config:a", JSON.stringify({ key: "test-fixture", base_url: "", model: "" })]]);
  const user = { id: "a", role: "user" } as CurrentUser;
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let body: unknown = null;
  Object.assign(globalThis, { window: { localStorage: { getItem: (key: string) => storage.get(key) ?? null, removeItem: (key: string) => storage.delete(key) } } });
  globalThis.fetch = async (_path, init) => {
    if (init?.method === "PUT") { body = JSON.parse(String(init.body)); return new Response("{}"); }
    return new Response(JSON.stringify({ ai: null }));
  };
  try {
    await syncLegacyAIConfig(user);
    assert.deepEqual(body, { provider: "openai_compatible", key: "test-fixture", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini" });
  } finally { globalThis.fetch = previousFetch; Object.assign(globalThis, { window: previousWindow }); }
});
