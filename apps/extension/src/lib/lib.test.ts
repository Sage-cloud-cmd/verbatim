import { expect, test } from "bun:test";
import { createApi, SETTINGS_CHANGED } from "./api";
import { normalizeServerOrigin } from "./origin";
import type { Settings } from "./settings";

const video = {
  id: "v1",
  title: "视频",
  platform: "bilibili",
  sourceUrl: "https://www.bilibili.com/video/BV1GJ411x7h7",
  durationMs: 1000,
  createdAt: "2026-09-01T08:00:00.000Z",
  coverUrl: null,
  transcript: { state: "ready" },
  notes: { state: "unconfigured" },
};

test("a response that arrives after the token or server changed is thrown away", async () => {
  let settings: Settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
  const switchTo = [
    { serverOrigin: "https://a.example.com", token: "token-bbbbbbbb" },
    { serverOrigin: "https://b.example.com", token: "token-aaaaaaaa" },
  ];
  for (const next of switchTo) {
    settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
    const api = createApi({
      readSettings: async () => settings,
      fetch: async () => {
        settings = next;
        return Response.json({ video });
      },
    });
    expect(await api.lookup("https://www.bilibili.com/video/BV1GJ411x7h7")).toEqual({
      ok: false,
      message: SETTINGS_CHANGED,
    });
  }
});

test("with unchanged settings the same response is used", async () => {
  const settings: Settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
  let seen: { url: string; auth: string | null } | undefined;
  const api = createApi({
    readSettings: async () => settings,
    fetch: async (url, init) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return Response.json({ video });
    },
  });
  const result = await api.lookup("https://www.bilibili.com/video/BV1GJ411x7h7");
  expect(result.ok).toBe(true);
  expect(seen).toEqual({
    url: "https://a.example.com/api/imports/lookup?pageUrl=https%3A%2F%2Fwww.bilibili.com%2Fvideo%2FBV1GJ411x7h7",
    auth: "Bearer token-aaaaaaaa",
  });
});

test("tokens only go to https servers, or plain http on this computer", () => {
  expect(normalizeServerOrigin("https://verbatim.example.com/some/page")).toBe(
    "https://verbatim.example.com",
  );
  expect(normalizeServerOrigin("http://localhost:5320")).toBe("http://localhost:5320");
  expect(normalizeServerOrigin("http://verbatim.example.com")).toBeNull();
  expect(normalizeServerOrigin("http://192.168.1.2:5320")).toBeNull();
  expect(normalizeServerOrigin("https://user:pass@verbatim.example.com")).toBeNull();
  expect(normalizeServerOrigin("javascript:alert(1)")).toBeNull();
});

test("a refused action shows the server's reason; other failures keep the extension's wording", async () => {
  const settings: Settings = { serverOrigin: "https://a.example.com", token: "token-aaaaaaaa" };
  const refusing = (code: string, message: string) =>
    createApi({
      readSettings: async () => settings,
      fetch: async () => Response.json({ error: { code, message } }, { status: 409 }),
    });
  expect(await refusing("conflict", "请先在设置里配置 LLM").regenerateNotes("v1")).toEqual({
    ok: false,
    message: "请先在设置里配置 LLM",
    code: "conflict",
  });
  const internal = await refusing("internal", "SQLITE_BUSY at /srv/app.db").retryVideo("v1");
  expect(internal.ok || internal.message).toBe("Verbatim 服务器出错了，请稍后再试。");
});
