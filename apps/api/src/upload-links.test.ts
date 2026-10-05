import { afterEach, expect, test } from "bun:test";
import {
  CreateUploadResponse,
  mcpTools,
  UPLOAD_LINK_HEADER,
  UploadLinkInfo,
} from "@verbatim/contract";
import { ORIGIN, testServer } from "./testing";

let server: ReturnType<typeof testServer>;
afterEach(() => server.cleanup());

type ToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: { text: string }[];
};

/** A signed-in person with an MCP token, the way DeepTutor acts for them. */
async function person() {
  const account = await server.signedIn();
  const { token } = server.tokens.create(account.id, { name: "DeepTutor", kind: "mcp" });
  return { ...account, token };
}

async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const response = await server.request("/mcp", {
    method: "POST",
    bearer: token,
    headers: {
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    json: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  return ((await response.json()) as { result: ToolResult }).result;
}

async function newLink(token: string, title?: string) {
  const result = await mcp(token, "create_upload_link", title ? { title } : {});
  const link = mcpTools.create_upload_link.output.parse(result.structuredContent);
  return { ...link, code: new URL(link.url).hash.slice(1) };
}

function viaLink(code: string, path: string, init: RequestInit & { json?: unknown } = {}) {
  return server.request(path, { ...init, headers: { [UPLOAD_LINK_HEADER]: code } });
}

async function info(code: string) {
  return UploadLinkInfo.parse(await (await viaLink(code, "/api/upload-link")).json());
}

function startUpload(code: string, bytes = "12345") {
  return viaLink(code, "/api/upload-link/uploads", {
    method: "POST",
    json: { filename: "录屏.mp4", sizeBytes: bytes.length, contentType: "video/mp4" },
  });
}

async function upload(code: string, bytes = "12345") {
  const started = CreateUploadResponse.parse(await (await startUpload(code, bytes)).json());
  const put = await viaLink(code, started.putPath, { method: "PUT", body: bytes });
  return { ...started, put: put.status };
}

function makeVideo(code: string, uploadId: string) {
  return viaLink(code, "/api/upload-link/video", { method: "POST", json: { uploadId } });
}

function expire(linkId: string) {
  server.db.$client.run("UPDATE upload_links SET expires_at = ? WHERE id = ?", [
    Date.now() - 1000,
    linkId,
  ]);
}

test("a link made over MCP takes one file into its owner's library and reports the video", async () => {
  server = testServer();
  const alice = await person();
  const link = await newLink(alice.token, "高效学习的三个方法");
  const before = await info(link.code);
  const { uploadId, put } = await upload(link.code);
  const made = await makeVideo(link.code, uploadId);
  const after = UploadLinkInfo.parse(await made.json());
  const status = await mcp(alice.token, "get_upload_link", { link_id: link.link_id });
  const reported = mcpTools.get_upload_link.output.parse(status.structuredContent);
  const library = await server.library.listVideos(alice.id, { limit: 10 });
  expect({
    url: link.url.startsWith(`${ORIGIN}/u#`),
    before: { state: before.state, title: before.title, video: before.video },
    put,
    made: made.status,
    after: { state: after.state, video: after.video },
    reported: { state: reported.state, video: reported.video?.video_id },
    library: library.items.map((v) => ({ id: v.id, title: v.title, platform: v.platform })),
  }).toEqual({
    url: true,
    before: { state: "open", title: "高效学习的三个方法", video: null },
    put: 204,
    made: 200,
    after: {
      state: "used",
      video: { title: "高效学习的三个方法", transcript: { state: "queued", position: 1 } },
    },
    reported: { state: "used", video: library.items[0]?.id },
    library: [{ id: expect.any(String), title: "高效学习的三个方法", platform: "upload" }],
  });
});

test("only the code's hash is stored", async () => {
  server = testServer();
  const alice = await person();
  const link = await newLink(alice.token);
  const rows = server.db.$client.query("SELECT * FROM upload_links").all();
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain(link.code);
});

test("the code counts only in its header, never in the address", async () => {
  server = testServer();
  const alice = await person();
  const link = await newLink(alice.token);
  const statuses = {
    query: (
      await server.request(`/api/upload-link?code=${link.code}&${UPLOAD_LINK_HEADER}=${link.code}`)
    ).status,
    bearer: (await server.request("/api/upload-link", { bearer: link.code })).status,
    unknown: (await viaLink("A".repeat(43), "/api/upload-link")).status,
    malformed: (await viaLink(`${link.code}=`, "/api/upload-link")).status,
    header: (await viaLink(link.code, "/api/upload-link")).status,
  };
  expect(statuses).toEqual({ query: 401, bearer: 401, unknown: 401, malformed: 401, header: 200 });
});

test("a disabled owner's links stop working", async () => {
  server = testServer();
  const alice = await person();
  const link = await newLink(alice.token);
  server.db.$client.run("UPDATE user SET banned = 1 WHERE id = ?", [alice.id]);
  expect((await viaLink(link.code, "/api/upload-link")).status).toBe(401);
});

test("an expired link says so and takes nothing more", async () => {
  server = testServer();
  const alice = await person();
  const link = await newLink(alice.token);
  const started = CreateUploadResponse.parse(await (await startUpload(link.code)).json());
  expire(link.link_id);
  const statuses = {
    start: (await startUpload(link.code)).status,
    put: (await viaLink(link.code, started.putPath, { method: "PUT", body: "12345" })).status,
    video: (await makeVideo(link.code, started.uploadId)).status,
  };
  const status = await mcp(alice.token, "get_upload_link", { link_id: link.link_id });
  expect({
    info: (await info(link.code)).state,
    statuses,
    mcp: status.structuredContent?.state,
    videos: (await server.library.listVideos(alice.id, { limit: 10 })).total,
  }).toEqual({
    info: "expired",
    statuses: { start: 403, put: 403, video: 403 },
    mcp: "expired",
    videos: 0,
  });
});

test("a used link makes no second video, even when asked twice at once", async () => {
  server = testServer();
  const alice = await person();
  const link = await newLink(alice.token);
  const { uploadId, putPath } = await upload(link.code);
  const twice = await Promise.all([makeVideo(link.code, uploadId), makeVideo(link.code, uploadId)]);
  const afterwards = {
    start: (await startUpload(link.code)).status,
    put: (await viaLink(link.code, putPath, { method: "PUT", body: "12345" })).status,
    video: (await makeVideo(link.code, uploadId)).status,
  };
  expect({
    twice: twice.map((r) => r.status).sort(),
    afterwards,
    videos: (await server.library.listVideos(alice.id, { limit: 10 })).total,
  }).toEqual({ twice: [200, 409], afterwards: { start: 409, put: 409, video: 409 }, videos: 1 });
});

test("a link fills only the upload started through it", async () => {
  server = testServer();
  const alice = await person();
  const first = await newLink(alice.token);
  const second = await newLink(alice.token);
  const started = CreateUploadResponse.parse(await (await startUpload(first.code)).json());
  // A signed-in upload of the same person, complete and ready to become a video.
  const own = CreateUploadResponse.parse(
    await (
      await server.request("/api/uploads", {
        method: "POST",
        cookie: alice.cookie,
        json: { filename: "a.mp3", sizeBytes: 5, contentType: "audio/mpeg" },
      })
    ).json(),
  );
  await server.request(own.putPath, { method: "PUT", cookie: alice.cookie, body: "12345" });
  const statuses = {
    otherLinksUpload: (
      await viaLink(second.code, started.putPath, { method: "PUT", body: "12345" })
    ).status,
    sessionUploadPut: (
      await viaLink(first.code, `/api/uploads/by-link/${own.uploadId}`, {
        method: "PUT",
        body: "12345",
      })
    ).status,
    sessionUploadVideo: (await makeVideo(first.code, own.uploadId)).status,
    ownUpload: (await viaLink(first.code, started.putPath, { method: "PUT", body: "12345" }))
      .status,
  };
  expect(statuses).toEqual({
    otherLinksUpload: 404,
    sessionUploadPut: 404,
    sessionUploadVideo: 404,
    ownUpload: 204,
  });
});

test("a video that cannot be made yet leaves the link open for another try", async () => {
  server = testServer({ limits: { maxActiveJobsPerUser: 1 } });
  const alice = await person();
  await server.library.submit(alice.id, {
    kind: "url",
    url: "https://www.bilibili.com/video/BV1ab411c7d1",
  });
  const link = await newLink(alice.token);
  const { uploadId } = await upload(link.code);
  const made = await makeVideo(link.code, uploadId);
  expect({ made: made.status, state: (await info(link.code)).state }).toEqual({
    made: 429,
    state: "open",
  });
});

test("someone else's link id fails exactly like a missing one", async () => {
  server = testServer();
  const alice = await person();
  const bob = await person();
  const link = await newLink(alice.token);
  const others = await mcp(bob.token, "get_upload_link", { link_id: link.link_id });
  const missing = await mcp(bob.token, "get_upload_link", { link_id: "no-such-link" });
  expect({ isError: others.isError, structured: others.structuredContent }).toEqual({
    isError: true,
    structured: undefined,
  });
  expect(others.content).toEqual(missing.content);
});

test("at most 20 links stay open at once; expired ones make room", async () => {
  server = testServer();
  const alice = await person();
  const ids: string[] = [];
  for (let i = 0; i < 20; i++) {
    ids.push((await server.uploadLinks.owner.create(alice.id, undefined)).id);
  }
  const refused = await mcp(alice.token, "create_upload_link", {});
  expire(ids[0] ?? "");
  const allowed = await mcp(alice.token, "create_upload_link", {});
  expect({
    refused: refused.isError,
    says: refused.content[0]?.text.includes("上传链接太多"),
    allowed: allowed.isError ?? false,
  }).toEqual({ refused: true, says: true, allowed: false });
});
