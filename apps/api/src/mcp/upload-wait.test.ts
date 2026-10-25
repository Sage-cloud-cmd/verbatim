import { afterEach, beforeEach, expect, test } from "bun:test";
import { mcpTools } from "@verbatim/contract";
import { claimNextJob, finishJob, recordHeartbeat, saveTranscript, user } from "@verbatim/db";
import { testServer } from "../testing";
import { fakeTokens } from "./fake-library";
import { dbPipeline, mcpEndpoint } from "./index";
import { type ToolContext, toolHandlers } from "./tools";
import type { WaitClock } from "./wait";

// get_upload_link holding on: first for the file a person sends through the link, then for its
// transcript. The upload-link service and the library are the real ones; the clock is not, and
// what the person and the worker do happens while the call sleeps on it.

let server: ReturnType<typeof testServer>;
beforeEach(() => {
  server = testServer();
  for (const id of ["alice", "bob"]) {
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  }
  recordHeartbeat(server.db, "w");
});
afterEach(() => server.cleanup());

/** A clock that runs `during[n]` while the call is in its n-th sleep (from 0). */
function stagedClock(during: Record<number, () => void | Promise<void>> = {}) {
  let now = 0;
  let sleeps = 0;
  const clock: WaitClock = {
    now: () => now,
    async sleep(ms) {
      await during[sleeps]?.();
      sleeps += 1;
      now += ms;
    },
  };
  return { clock, slept: () => sleeps };
}

function tools(clock: WaitClock, wait: number, shiftMs = 0): ToolContext {
  return {
    library: server.library,
    uploadLinks: server.uploadLinks.owner,
    pipeline: dbPipeline(server.db, () => Date.now() + shiftMs),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: wait,
    clock,
  };
}

/** A link made over MCP, and the three steps the upload page takes through it. */
async function linked() {
  const made = await toolHandlers.create_upload_link(tools(stagedClock().clock, 0), {
    title: "小鹅通第三课",
  });
  const code = made.structured.url.split("#")[1] ?? "";
  const row = server.uploadLinks.byCode(code);
  if (!row) throw new Error("the link was not made");
  const caller = { userId: row.userId, linkId: row.id };
  const bytes = new Uint8Array(2_000).fill(7);
  let uploadId = "";
  return {
    id: made.structured.link_id,
    start() {
      uploadId = server.uploadLinks.createUpload(caller, {
        filename: "录屏.mp4",
        sizeBytes: bytes.length,
        contentType: "video/mp4",
      }).uploadId;
    },
    async finish() {
      await server.uploadLinks.receive(caller, uploadId, new Response(bytes).body);
      const info = await server.uploadLinks.createVideo(caller, { uploadId });
      if (info.state !== "used") throw new Error("the video was not made");
    },
  };
}

/** The worker takes the uploaded video's job and stores a transcript for it. */
function transcribe() {
  const job = claimNextJob(server.db, "w", 90_000);
  if (!job) throw new Error("nothing was queued");
  finishJob(server.db, job.id, "w", { state: "succeeded" });
  saveTranscript(server.db, job.videoId, {
    origin: "asr",
    engine: "test",
    language: "zh",
    segments: [{ startMs: 0, endMs: 4000, text: "这一课讲的是时间安排。" }],
  });
}

test("a file that arrives while the call holds on is waited for, and then its transcript, in the same call", async () => {
  const link = await linked();
  const { clock, slept } = stagedClock({
    1: () => link.start(),
    2: () => link.finish(),
    4: () => transcribe(),
  });
  const said: string[] = [];
  const result = await toolHandlers.get_upload_link(
    tools(clock, 25),
    { link_id: link.id },
    { progress: async ({ message }) => void said.push(message) },
  );
  expect(result.structured).toMatchObject({
    state: "used",
    uploading: false,
    next: "read",
    eta_seconds: 0,
    transcript: { has_more: false },
    video: { title: "小鹅通第三课", transcript: { state: "ready" } },
  });
  // It answered at the reading that found the transcript, not at the deadline.
  expect(slept()).toBe(5);
  expect(said).toEqual(["等待上传", "正在上传", "排队中（第 1 位）", "转录已完成"]);
  expect(result.text).toStartWith("用户已经通过链接上传：**小鹅通第三课**");
  expect(result.text).toContain("这一课讲的是时间安排。");
  expect(result.text.split("\n").at(-1)).toContain("上面就是完整原文");
  expect(mcpTools.get_upload_link.output.safeParse(result.structured).success).toBe(true);
});

test("the file and the transcript share one wait: what the file took is not waited again", async () => {
  const link = await linked();
  const { clock, slept } = stagedClock({ 0: () => link.start(), 3: () => link.finish() });
  const result = await toolHandlers.get_upload_link(tools(clock, 6), { link_id: link.id });
  // The video is there but nobody transcribes it within the 6 seconds: wait, as for any video.
  expect(result.structured).toMatchObject({ state: "used", uploading: false, next: "wait" });
  expect(slept()).toBe(6);
  expect(result.text.split("\n").at(-1)).toContain("现在就再调用 get_video_status");
});

test("nothing uploaded: the whole wait is held, then the user is asked to upload", async () => {
  const link = await linked();
  const { clock, slept } = stagedClock();
  const result = await toolHandlers.get_upload_link(tools(clock, 4), { link_id: link.id });
  expect(result.structured).toMatchObject({
    state: "open",
    uploading: false,
    next: "upload",
    video: null,
    transcript: null,
    eta_seconds: null,
  });
  expect(slept()).toBe(4);
  // Nothing arrived, but the page may still be taking the sound out of the file: not "not started".
  expect(result.text).toStartWith("还没收到文件");
  expect(result.text).toContain("如果页面显示正在处理，等它显示「已交给 Verbatim」再说一声");
  expect(result.text).not.toContain("还没有开始");
  expect(result.text).toContain("这一轮不要再等");
  expect(result.text).not.toContain("现在就再调用");
});

test("a server told to stop does not go on waiting for a file", async () => {
  const link = await linked();
  const stop = new AbortController();
  const { clock, slept } = stagedClock({ 1: () => stop.abort() });
  const ctx = tools(clock, 25);
  ctx.stopping = stop.signal;
  const result = await toolHandlers.get_upload_link(ctx, { link_id: link.id });
  expect(result.structured).toMatchObject({ state: "open", next: "upload" });
  expect(slept()).toBe(2);
});

test("a file still arriving when the server is told to stop: this turn stops, and the user is told what to look at", async () => {
  const link = await linked();
  link.start();
  const stop = new AbortController();
  const { clock } = stagedClock({ 1: () => stop.abort() });
  const ctx = tools(clock, 25);
  ctx.stopping = stop.signal;
  const result = await toolHandlers.get_upload_link(ctx, { link_id: link.id });
  expect(result.structured).toMatchObject({ state: "open", uploading: true, next: "upload" });
  expect(result.text).toContain("服务器正在重启");
  expect(result.text).toContain("这一轮不要再调用 Verbatim 的工具");
  expect(result.text).toContain("传断了就点「重试」");
  expect(result.text).not.toContain("现在就再调用");
});

test("a file still arriving at the deadline: call again; one that has been arriving for too long: over to the user", async () => {
  const link = await linked();
  link.start();
  const arriving = await toolHandlers.get_upload_link(tools(stagedClock().clock, 2), {
    link_id: link.id,
  });
  expect(arriving.structured).toMatchObject({ state: "open", uploading: true, next: "wait" });
  expect(arriving.text).toContain("文件正在上传");
  expect(arriving.text).toContain(`现在就再调用 get_upload_link（link_id: \`${link.id}\`）`);

  // The same upload, looked at 181 seconds after it began.
  const late = tools(stagedClock().clock, 0, 181_000);
  const stuck = await toolHandlers.get_upload_link(late, { link_id: link.id });
  expect(stuck.structured).toMatchObject({ state: "open", uploading: true, next: "upload" });
  expect(stuck.text).toContain("文件约 4 分钟前开始上传，还没有传完");
  expect(stuck.text).not.toContain("现在就再调用");

  // Whether a file is arriving is the link owner's to know.
  expect(late.pipeline.uploadingMs("bob", link.id)).toBeNull();
  expect(late.pipeline.uploadingMs("alice", link.id)).toBeGreaterThan(180_000);
});

test("asked again and again once the upload is a video, the turn's calls go on being counted", async () => {
  const link = await linked();
  link.start();
  await link.finish();
  const ctx = tools(stagedClock().clock, 25);
  ctx.waitSeries = new Map();
  const answers: string[] = [];
  for (let calls = 0; calls < 9; calls++) {
    const result = await toolHandlers.get_upload_link(ctx, { link_id: link.id });
    answers.push(result.structured.next);
    if (result.structured.next !== "wait") break;
  }
  // Nobody transcribes it: the first call and five more, then later, as for get_video_status.
  expect(answers).toEqual(["wait", "wait", "wait", "wait", "wait", "later"]);
});

test("a link that can no longer take a file is not waited on", async () => {
  const expired = await linked();
  server.db.$client.run("UPDATE upload_links SET expires_at = ? WHERE id = ?", [
    Date.now() - 1000,
    expired.id,
  ]);
  const first = stagedClock();
  const over = await toolHandlers.get_upload_link(tools(first.clock, 25), { link_id: expired.id });
  expect(over.structured).toMatchObject({ state: "expired", next: "upload", video: null });
  expect(first.slept()).toBe(0);
  expect(over.text).toContain("已经过期");

  // Used, but the video it made was deleted since.
  const used = await linked();
  used.start();
  await used.finish();
  const [video] = (await server.library.listVideos("alice", { limit: 1 })).items;
  await server.library.remove("alice", video?.id ?? "");
  const second = stagedClock();
  const gone = await toolHandlers.get_upload_link(tools(second.clock, 25), { link_id: used.id });
  expect(gone.structured).toMatchObject({ state: "used", next: "upload", video: null });
  expect(second.slept()).toBe(0);
  expect(gone.text).toContain("后来被删除了");

  // Deleted in the instant between reading the link and reading its video: the same answer.
  const raced = await linked();
  raced.start();
  await raced.finish();
  const ctx = tools(stagedClock().clock, 25);
  const owner = ctx.uploadLinks;
  ctx.uploadLinks = {
    create: owner.create,
    async status(userId, id) {
      const link = await owner.status(userId, id);
      if (link.videoId) await server.library.remove(userId, link.videoId);
      return link;
    },
  };
  const late = await toolHandlers.get_upload_link(ctx, { link_id: raced.id });
  expect(late.structured).toMatchObject({ state: "used", next: "upload", video: null });
  expect(late.text).toContain("后来被删除了");
});

test("with a progress token the answer is a stream, like the other waiting tools", async () => {
  const link = await linked();
  const handle = mcpEndpoint({
    library: server.library,
    tokens: fakeTokens({ "alice-token": "alice" }),
    uploadLinks: server.uploadLinks.owner,
    pipeline: dbPipeline(server.db),
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  });
  const response = await handle(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer alice-token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get_upload_link",
          arguments: { link_id: link.id },
          _meta: { progressToken: 7 },
        },
      }),
    }),
  );
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const body = await response.text();
  expect(body).toContain("等待上传");
  expect(body).toContain('"next":"upload"');
});
