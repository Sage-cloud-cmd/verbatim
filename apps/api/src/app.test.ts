import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import {
  ApiError,
  BilibiliParts,
  BilibiliPartsImport,
  CreateTokenResponse,
  CreateUploadResponse,
  CreateVideoResponse,
  routes,
  TranscriptPage,
  VideoPage,
  VideoSummary,
} from "@verbatim/contract";
import { JobFailure } from "@verbatim/core";
import { coverFile, recordTranscript, session, videos } from "@verbatim/db";
import { FAKE_JPEG, fakePlatforms } from "@verbatim/db/testing";
import { parseRange } from "./media";
import { testServer } from "./testing";

let server: ReturnType<typeof testServer> | undefined;
afterEach(() => server?.cleanup());

function concrete(path: string): string {
  return path.replace(":slot", "llm").replace(/:[a-zA-Z]+/g, "some-id");
}

test("every contract route is mounted and enforces its access rule", async () => {
  server = testServer();
  for (const [name, route] of Object.entries(routes)) {
    const response = await server.request(concrete(route.path), { method: route.method });
    const expected = route.access === "public" ? 200 : 401;
    expect({ name, status: response.status }).toEqual({ name, status: expected });
    if (expected === 401)
      expect(ApiError.parse(await response.json()).error.code).toBe("unauthorized");
  }
  expect((await server.request("/api/nothing-here")).status).toBe(404);
});

test("members are kept out of admin routes and Better Auth's extra endpoints are closed", async () => {
  server = testServer();
  const member = await server.signedIn("member");
  const admin = await server.signedIn("admin");
  expect((await server.request("/api/admin/users", { cookie: member.cookie })).status).toBe(403);
  expect((await server.request("/api/admin/users", { cookie: admin.cookie })).status).toBe(200);
  const signUp = await server.request("/api/auth/sign-up/email", {
    method: "POST",
    json: { email: "new@example.test", password: "long-enough-pass", name: "n" },
  });
  expect(signUp.status).toBe(404);
  const impersonate = await server.request("/api/auth/admin/impersonate-user", {
    method: "POST",
    cookie: admin.cookie,
    json: { userId: member.id },
  });
  expect(impersonate.status).toBe(404);
  // The only admin cannot demote themself; demoting a member-to-be is fine.
  const demote = await server.request(`/api/admin/users/${admin.id}`, {
    method: "PATCH",
    cookie: admin.cookie,
    json: { role: "member" },
  });
  expect(demote.status).toBe(409);
});

test("a session renewed by use reaches the browser on whatever answers; a fresh one sets nothing", async () => {
  server = testServer();
  const person = await server.signedIn();
  const ask = (path: string) =>
    server?.request(path, { cookie: person.cookie }) as Promise<Response>;
  const row = () => server?.db.select().from(session).all()[0];
  /** As if the session was last renewed 25 hours ago: it lasts a week from each renewal. */
  const age = () => {
    const signedInFor = (row()?.expiresAt.getTime() ?? 0) - Date.now();
    server?.db
      .update(session)
      .set({ expiresAt: new Date(Date.now() + signedInFor - 25 * 3_600_000) })
      .run();
  };

  /** The status and the cookies (`name=value`) an answer sets. */
  const sent = (response: Response) => ({
    status: response.status,
    cookies: response.headers.getSetCookie().map((c) => c.split(";")[0]),
  });

  expect(sent(await ask("/api/me"))).toEqual({ status: 200, cookies: [] });

  age();
  const renewed = await ask("/api/me");
  // The same session, for as long as the server now keeps it.
  expect(sent(renewed)).toEqual({ status: 200, cookies: [person.cookie] });
  const lifetime = Number(/Max-Age=(\d+)/i.exec(renewed.headers.getSetCookie()[0] ?? "")?.[1]);
  const kept = (row()?.expiresAt.getTime() ?? 0) - Date.now();
  expect(Math.abs(lifetime * 1000 - kept)).toBeLessThan(5_000);
  // Renewed once: the requests of the next day add nothing.
  expect(sent(await ask("/api/me"))).toEqual({ status: 200, cookies: [] });

  // An error answers the request that renews it.
  age();
  expect(sent(await ask("/api/videos/no-such-video"))).toEqual({
    status: 404,
    cookies: [person.cookie],
  });

  // So does a file, which arrives whole.
  const at = new Date(1_790_000_000_000);
  server.db
    .insert(videos)
    .values({
      id: "v",
      userId: person.id,
      platform: "upload",
      title: "v",
      coverAt: at,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  writeFileSync(coverFile(server.paths, "v"), FAKE_JPEG);
  age();
  const cover = await ask("/api/videos/v/cover");
  expect(sent(cover)).toEqual({ status: 200, cookies: [person.cookie] });
  expect(new Uint8Array(await cover.arrayBuffer())).toEqual(FAKE_JPEG);
  // A cover is kept by the browser for good, but not the copy that carries a cookie.
  expect(cover.headers.get("cache-control")).toBe("no-store");

  // A request without a session is handed nobody's cookie.
  expect(sent(await server.request("/api/me"))).toEqual({ status: 401, cookies: [] });
});

test("a transcript asked for by revision comes whole and may be kept for good; nothing else may", async () => {
  server = testServer();
  const owner = await server.signedIn();
  const other = await server.signedIn();
  const at = new Date(1_790_000_000_000);
  server.db
    .insert(videos)
    .values({
      id: "long",
      userId: owner.id,
      platform: "upload",
      title: "三小时的课",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  const segments = Array.from({ length: 5_000 }, (_, i) => ({
    startMs: i * 2_000,
    endMs: i * 2_000 + 1_900,
    text: `第 ${i} 句`,
  }));
  recordTranscript(
    server.db,
    { id: "long", userId: owner.id },
    { origin: "asr", engine: null, language: null, segments },
  );
  const read = (query: string, cookie = owner.cookie, id = "long") =>
    server?.request(`/api/videos/${id}/transcript?${query}`, { cookie }) as Promise<Response>;
  /** What a response says about being kept, and for whom. */
  const kept = (response: Response) => ({
    status: response.status,
    cache: response.headers.get("cache-control"),
    vary: (response.headers.get("vary") ?? "")
      .toLowerCase()
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .sort(),
  });
  const forGood = {
    status: 200,
    cache: "private, max-age=31536000, immutable",
    vary: ["authorization", "cookie"],
  };
  const notKept = (status: number) => ({ status, cache: null, vary: [] });

  // One request reads all of it.
  const whole = await read("limit=10000&expectedRevision=1");
  expect(kept(whole)).toEqual(forGood);
  const page = TranscriptPage.parse(await whole.json());
  expect(page.segments.map((s) => s.index)).toEqual(segments.map((_, i) => i));
  expect(page.nextCursor).toBeNull();

  // Without a revision the answer is whatever the transcript is now; a wrong one is refused.
  expect(kept(await read("limit=10000"))).toEqual(notKept(200));
  expect(kept(await read("expectedRevision=2"))).toEqual(notKept(409));

  // Someone else's video is a missing one, whatever revision is named.
  const missing = await read("expectedRevision=1", other.cookie, "no-such-video");
  const body = await missing.text();
  for (const revision of [1, 2]) {
    const foreign = await read(`expectedRevision=${revision}`, other.cookie);
    expect({ ...kept(foreign), body: await foreign.text() }).toEqual({ ...notKept(404), body });
  }
});

test("disabling an account signs it out and revokes its tokens", async () => {
  server = testServer();
  const admin = await server.signedIn("admin");
  const member = await server.signedIn("member");
  const created = await server.request("/api/tokens", {
    method: "POST",
    cookie: member.cookie,
    json: { name: "ext", kind: "extension" },
  });
  const { token } = CreateTokenResponse.parse(await created.json());
  const lookup = `/api/imports/lookup?pageUrl=${encodeURIComponent("https://example.test/a.mp3")}`;
  expect((await server.request(lookup, { bearer: token })).status).toBe(200);
  expect((await server.request("/api/me", { cookie: member.cookie })).status).toBe(200);

  const disabled = await server.request(`/api/admin/users/${member.id}`, {
    method: "PATCH",
    cookie: admin.cookie,
    json: { disabled: true },
  });
  expect(disabled.status).toBe(200);
  expect((await server.request(lookup, { bearer: token })).status).toBe(401);
  expect((await server.request("/api/me", { cookie: member.cookie })).status).toBe(401);
});

test("tokens only work for their own kind, are capped per kind, and die when deleted", async () => {
  server = testServer();
  const person = await server.signedIn();
  const create = (kind: "mcp" | "extension") =>
    server?.request("/api/tokens", {
      method: "POST",
      cookie: person.cookie,
      json: { name: kind, kind },
    }) as Promise<Response>;
  const mcp = CreateTokenResponse.parse(await (await create("mcp")).json());
  const ext = CreateTokenResponse.parse(await (await create("extension")).json());
  expect(mcp.token).not.toBe(ext.token);
  expect(await server.tokens.auth.userForToken("mcp", mcp.token)).toBe(person.id);
  expect(await server.tokens.auth.userForToken("extension", mcp.token)).toBeNull();
  const lookup = `/api/imports/lookup?pageUrl=${encodeURIComponent("https://example.test/a.mp3")}`;
  expect((await server.request(lookup, { bearer: mcp.token })).status).toBe(401);

  for (let i = 0; i < 4; i++) expect((await create("extension")).status).toBe(200);
  expect((await create("extension")).status).toBe(429);

  const listed = await (await server.request("/api/tokens", { cookie: person.cookie })).json();
  expect(JSON.stringify(listed)).not.toContain(ext.token);
  await server.request(`/api/tokens/${ext.info.id}`, { method: "DELETE", cookie: person.cookie });
  expect((await server.request(lookup, { bearer: ext.token })).status).toBe(401);
});

test("an extension token may transcribe again and regenerate notes, only on its owner's videos", async () => {
  server = testServer();
  const alice = await server.signedIn();
  const bob = await server.signedIn();
  const extensionToken = async (cookie: string) => {
    const response = await server?.request("/api/tokens", {
      method: "POST",
      cookie,
      json: { name: "ext", kind: "extension" },
    });
    return CreateTokenResponse.parse(await response?.json()).token;
  };
  const aliceExt = await extensionToken(alice.cookie);
  const bobExt = await extensionToken(bob.cookie);
  const imported = await server.request("/api/imports", {
    method: "POST",
    bearer: aliceExt,
    json: {
      kind: "subtitles",
      pageUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      title: "字幕视频",
      language: "zh",
      segments: [{ startMs: 0, endMs: 2_000, text: "大家好" }],
    },
  });
  const { video } = CreateVideoResponse.parse(await imported.json());
  // An LLM added after the import: the notes the panel offers to generate.
  await server.request("/api/settings/providers/llm", {
    method: "PUT",
    cookie: alice.cookie,
    json: {
      provider: "openai_compatible",
      baseUrl: "https://llm.example.test/v1",
      model: "m",
      apiKey: "sk-good-0123456789",
    },
  });

  const regenerate = `/api/videos/${video.id}/notes/regenerate`;
  const retry = `/api/videos/${video.id}/retry`;
  const generated = await server.request(regenerate, { method: "POST", bearer: aliceExt });
  expect(generated.status).toBe(200);
  expect(VideoSummary.parse(await generated.json()).notes).toEqual({ state: "queued" });
  // Reaches the library (which answers for itself), not the door.
  expect((await server.request(retry, { method: "POST", bearer: aliceExt })).status).not.toBe(401);

  for (const path of [regenerate, retry]) {
    const response = await server.request(path, { method: "POST", bearer: bobExt });
    expect({ path, status: response.status }).toEqual({ path, status: 404 });
  }
  // Every other write stays with the signed-in person.
  const removed = await server.request(`/api/videos/${video.id}`, {
    method: "DELETE",
    bearer: aliceExt,
  });
  expect(removed.status).toBe(401);
});

test("a Bilibili video's parts are read and handed over with an extension token too, not an MCP one", async () => {
  server = testServer({
    platforms: fakePlatforms({
      bilibiliParts: async () => ({
        title: "合集",
        parts: [
          { p: 1, name: "一", durationMs: 1_000 },
          { p: 2, name: "二", durationMs: 2_000 },
        ],
      }),
    }),
  });
  const person = await server.signedIn();
  const token = async (kind: "mcp" | "extension") => {
    const response = await server?.request("/api/tokens", {
      method: "POST",
      cookie: person.cookie,
      json: { name: kind, kind },
    });
    return CreateTokenResponse.parse(await response?.json()).token;
  };
  const extension = await token("extension");
  const mcp = await token("mcp");
  const pageUrl = "https://www.bilibili.com/video/BV1ab411c7de?p=2";
  const list = `/api/bilibili/parts?pageUrl=${encodeURIComponent(pageUrl)}`;
  const handOver = (bearer: string) =>
    server?.request("/api/bilibili/parts", {
      method: "POST",
      bearer,
      json: { pageUrl },
    }) as Promise<Response>;

  expect((await server.request(list, { bearer: mcp })).status).toBe(401);
  expect((await handOver(mcp)).status).toBe(401);
  const listed = await server.request(list, { bearer: extension });
  expect(listed.status).toBe(200);
  expect(BilibiliParts.parse(await listed.json()).parts).toHaveLength(2);
  const handed = await handOver(extension);
  expect(handed.status).toBe(200);
  expect(BilibiliPartsImport.parse(await handed.json())).toMatchObject({ queued: 2, existing: 0 });
  const bySession = await server.request(list, { cookie: person.cookie });
  expect(BilibiliParts.parse(await bySession.json()).parts.every((p) => p.video)).toBe(true);
});

test("a provider key never appears in any response, error or the database file", async () => {
  const secret = "sk-TOPSECRET-verbatim-0123456789";
  server = testServer({
    platforms: fakePlatforms({
      async testProvider(_slot, credentials) {
        throw new Error(`upstream said no to ${credentials.apiKey}`);
      },
      async listModels(_slot, credentials) {
        throw new JobFailure("llm_failed", `bad key ${credentials.apiKey}`);
      },
    }),
  });
  const person = await server.signedIn();
  const bodies: string[] = [];
  const call = async (method: string, path: string, json?: unknown) => {
    const response = await server?.request(path, { method, cookie: person.cookie, json });
    bodies.push(`${response?.status} ${await response?.text()}`);
    return response;
  };
  const draft = {
    provider: "openai_compatible",
    baseUrl: "https://llm.example.test/v1",
    model: "m",
  };
  await call("PUT", "/api/settings/providers/llm", { ...draft, apiKey: secret });
  await call("GET", "/api/settings/providers");
  await call("PUT", "/api/settings/providers/llm", draft);
  await call("POST", "/api/settings/providers/llm/test", draft);
  await call("POST", "/api/settings/providers/llm/models", draft);
  await call("POST", "/api/settings/providers/llm/test", { ...draft, apiKey: secret });
  const moved = await call("PUT", "/api/settings/providers/llm", {
    ...draft,
    baseUrl: "https://elsewhere.example.test/v1",
  });
  expect(moved?.status).toBe(400);
  await call("PUT", "/api/settings/providers/llm", { ...draft, apiKey: 42 });

  expect(bodies.join("\n")).not.toContain("TOPSECRET");
  expect(bodies[1]).toContain('"keyHint":"6789"');
  const dump = Buffer.from(server.db.$client.serialize()).toString("latin1");
  expect(dump).not.toContain("TOPSECRET");
});

test("a provider failing to list models is its answer, not a server error", async () => {
  let failure = new JobFailure("llm_failed", "接口返回的内容无法识别");
  server = testServer({
    platforms: fakePlatforms({
      async listModels() {
        throw failure;
      },
    }),
  });
  const person = await server.signedIn();
  const list = async () => {
    const response = await server?.request("/api/settings/providers/llm/models", {
      method: "POST",
      cookie: person.cookie,
      json: { provider: "openai_compatible", baseUrl: "https://llm.example.test", apiKey: "k" },
    });
    return { status: response?.status, body: await response?.json() };
  };
  expect(await list()).toEqual({ status: 200, body: { ok: false, reason: "unreachable" } });
  failure = new JobFailure("llm_auth_failed");
  expect(await list()).toEqual({ status: 200, body: { ok: false, reason: "auth_failed" } });
});

test("provider endpoints on internal addresses are refused before saving or calling", async () => {
  server = testServer();
  const person = await server.signedIn();
  for (const baseUrl of [
    "http://127.0.0.1:11434/v1",
    "http://localhost/v1",
    "http://10.0.0.8/v1",
  ]) {
    const response = await server.request("/api/settings/providers/llm", {
      method: "PUT",
      cookie: person.cookie,
      json: { provider: "openai_compatible", baseUrl, model: "m", apiKey: "k" },
    });
    expect({ baseUrl, status: response.status }).toEqual({ baseUrl, status: 400 });
  }
  const listed = await server.request("/api/settings/providers", { cookie: person.cookie });
  expect(await listed.json()).toEqual({ slots: [] });
});

test("a local upload is checked, streamed to disk and becomes a queued video", async () => {
  server = testServer();
  const person = await server.signedIn();
  const post = (json: unknown) =>
    server?.request("/api/uploads", {
      method: "POST",
      cookie: person.cookie,
      json,
    }) as Promise<Response>;
  expect((await post({ filename: "a.mp3", sizeBytes: 5, contentType: "video/mp4" })).status).toBe(
    422,
  );
  expect(
    (await post({ filename: "a.mp3", sizeBytes: 10 ** 9, contentType: "audio/mpeg" })).status,
  ).toBe(413);
  const { uploadId, putPath } = CreateUploadResponse.parse(
    await (await post({ filename: "../talk.mp3", sizeBytes: 5, contentType: "audio/mpeg" })).json(),
  );
  const put = (body: string) =>
    server?.request(putPath, { method: "PUT", cookie: person.cookie, body }) as Promise<Response>;
  expect((await put("123456")).status).toBe(413);
  const early = await server.request("/api/videos", {
    method: "POST",
    cookie: person.cookie,
    json: { kind: "upload", uploadId },
  });
  expect(early.status).toBe(409);
  expect((await put("12345")).status).toBe(204);
  const created = await server.request("/api/videos", {
    method: "POST",
    cookie: person.cookie,
    json: { kind: "upload", uploadId },
  });
  expect(await created.json()).toMatchObject({
    reused: false,
    video: { title: "talk", platform: "upload", transcript: { state: "queued" } },
  });
});

test("writes with a session cookie from an untrusted page are refused", async () => {
  server = testServer();
  const person = await server.signedIn();
  const response = await server.app.request("http://localhost:5320/api/tokens", {
    method: "POST",
    headers: {
      cookie: person.cookie,
      origin: "https://evil.example",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "x", kind: "mcp" }),
  });
  expect(response.status).toBe(403);
});

test("byte ranges for the player", () => {
  expect(parseRange("bytes=0-99", 1_000)).toEqual({ start: 0, end: 99 });
  expect(parseRange("bytes=900-", 1_000)).toEqual({ start: 900, end: 999 });
  expect(parseRange("bytes=-100", 1_000)).toEqual({ start: 900, end: 999 });
  expect(parseRange("bytes=0-5000", 1_000)).toEqual({ start: 0, end: 999 });
  expect(parseRange("bytes=1000-", 1_000)).toBe("invalid");
  expect(parseRange("bytes=5-1", 1_000)).toBe("invalid");
  expect(parseRange(null, 1_000)).toBeNull();
});

test("a cover is served only to its owner, cached for good, listed as its path, gone with the video", async () => {
  server = testServer();
  const owner = await server.signedIn();
  const other = await server.signedIn();
  const at = new Date(1_790_000_000_000);
  for (const [id, coverAt] of [
    ["with", at],
    ["without", null],
  ] as const) {
    server.db
      .insert(videos)
      .values({
        id,
        userId: owner.id,
        platform: "upload",
        title: id,
        coverAt,
        createdAt: at,
        updatedAt: at,
      })
      .run();
  }
  mkdirSync(server.paths.covers, { recursive: true });
  writeFileSync(coverFile(server.paths, "with"), FAKE_JPEG);

  const mine = await server.request("/api/videos/with/cover?v=1790000000000", {
    cookie: owner.cookie,
  });
  expect(mine.status).toBe(200);
  expect(mine.headers.get("content-type")).toBe("image/jpeg");
  expect(mine.headers.get("cache-control")).toContain("immutable");
  expect(new Uint8Array(await mine.arrayBuffer())).toEqual(FAKE_JPEG);
  const theirs = await server.request("/api/videos/with/cover", { cookie: other.cookie });
  expect(theirs.status).toBe(404);
  const none = await server.request("/api/videos/without/cover", { cookie: owner.cookie });
  expect(none.status).toBe(404);

  const listed = VideoPage.parse(
    await (await server.request("/api/videos", { cookie: owner.cookie })).json(),
  );
  expect(Object.fromEntries(listed.items.map((v) => [v.id, v.coverUrl]))).toEqual({
    with: "/api/videos/with/cover?v=1790000000000",
    without: null,
  });

  await server.request("/api/videos/with", { method: "DELETE", cookie: owner.cookie });
  expect(existsSync(coverFile(server.paths, "with"))).toBe(false);
});
