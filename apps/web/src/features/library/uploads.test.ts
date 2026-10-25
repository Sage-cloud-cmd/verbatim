import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { CreateVideoResponse } from "@verbatim/contract";
import { isUploadable } from "../../api/upload";
import {
  cancelUpload,
  dismissUpload,
  retryUpload,
  startUpload,
  type UploadContext,
  uploadsNow,
} from "./uploads";

// ---------------------------------------------------------------- a browser's worth of stand-ins

type Outcome = "ok" | "network" | "wait";
/** The PUT of the file's bytes: each `send` takes the next outcome; "wait" stays open. */
class FakeXhr {
  static outcomes: Outcome[] = [];
  static sent: unknown[] = [];
  static open: FakeXhr[] = [];
  upload: { onprogress?: (event: unknown) => void } = {};
  status = 0;
  responseText = "";
  statusText = "";
  withCredentials = false;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  open() {}
  setRequestHeader() {}
  send(body: unknown) {
    FakeXhr.sent.push(body);
    const outcome = FakeXhr.outcomes.shift() ?? "ok";
    if (outcome === "wait") FakeXhr.open.push(this);
    else queueMicrotask(() => this.finish(outcome));
  }
  finish(outcome: "ok" | "network") {
    if (outcome === "network") return this.onerror?.();
    this.status = 204;
    this.onload?.();
  }
  abort() {
    this.onabort?.();
  }
}

const globals = globalThis as Record<string, unknown>;
const real = { fetch: globalThis.fetch, xhr: globals.XMLHttpRequest, window: globals.window };
let unloadGuards = 0;
let posts: { path: string; body: Record<string, unknown> }[] = [];
let answers: Record<string, (() => Response)[]> = {};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const video = {
  id: "v_new",
  title: "讲座",
  platform: "upload",
  sourceUrl: null,
  durationMs: null,
  createdAt: "2026-09-01T00:00:00.000Z",
  transcript: { state: "queued", position: 1 },
  notes: { state: "waiting" },
  coverUrl: null,
};
const uploadMade = () =>
  json({ uploadId: "up1", putPath: "/api/uploads/up1", expiresAt: "2026-09-02T00:00:00.000Z" });
const videoMade = () => json({ video, reused: false });
const refused = (code: string, status: number) => () =>
  json({ error: { code, message: code } }, status);

beforeEach(() => {
  FakeXhr.outcomes = [];
  FakeXhr.sent = [];
  FakeXhr.open = [];
  unloadGuards = 0;
  posts = [];
  answers = {};
  globals.XMLHttpRequest = FakeXhr;
  globals.window = {
    // The toast a failure raises asks for a timer to go away by; nothing here outlives a test.
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    addEventListener: (type: string) => {
      if (type === "beforeunload") unloadGuards += 1;
    },
    removeEventListener: (type: string) => {
      if (type === "beforeunload") unloadGuards -= 1;
    },
  };
  // Each path answers with its queued answers in turn, then with the usual success.
  globalThis.fetch = (async (path: string, init: RequestInit) => {
    posts.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const next = answers[path]?.shift();
    return next ? next() : path === "/api/uploads" ? uploadMade() : videoMade();
  }) as unknown as typeof fetch;
});
afterEach(() => {
  dismissUpload();
  globalThis.fetch = real.fetch;
  globals.XMLHttpRequest = real.xhr;
  globals.window = real.window;
});

function context(): UploadContext & { created: CreateVideoResponse[] } {
  const created: CreateVideoResponse[] = [];
  return {
    client: new QueryClient(),
    limits: {
      maxUploadBytes: 1024 ** 3,
      maxDurationMs: 3 * 3_600_000,
      maxActiveJobsPerUser: 3,
      mediaRetentionDays: 30,
    },
    activeJobs: 0,
    onCreated: (result) => created.push(result),
    created,
  };
}
const lecture = () => new File([new Uint8Array(64)], "讲座.mp3", { type: "audio/mpeg" });
const paths = () => posts.map((p) => p.path);

// ---------------------------------------------------------------- the behaviour

test("a file the server would not take is refused before anything is sent, picked or dropped", async () => {
  // An .amr recording: the browser gives it no type, the server takes no .amr.
  await startUpload(new File([new Uint8Array(64)], "录音.amr", { type: "" }), context());
  expect(posts).toEqual([]);
  expect(uploadsNow().error).toContain("这种格式传不了");
  // An .avi without a type goes up as the type the server takes for it.
  const lesson = context();
  await startUpload(new File([new Uint8Array(64)], "课.avi", { type: "" }), lesson);
  expect(posts[0]?.body.contentType).toBe("video/x-msvideo");
  expect(lesson.created).toHaveLength(1);
});

test("a big MP4/MOV video is judged as the sound it goes up as; a small one as itself", () => {
  const MB = 1024 * 1024;
  const file = (name: string, type: string, size: number) => ({ name, type, size });
  // Over 50 MB the sound is cut out and goes up as an .m4a, which the server takes.
  expect(isUploadable(file("课.m4v", "video/x-m4v", 60 * MB))).toBe(true);
  expect(isUploadable(file("录屏.mp4", "video/quicktime", 60 * MB))).toBe(true);
  expect(isUploadable(file("录屏.mov", "video/mp4", 60 * MB))).toBe(true);
  // Smaller ones go up as they are: the server takes no .m4v, nor an .mp4 called QuickTime.
  expect(isUploadable(file("课.m4v", "video/x-m4v", 10 * MB))).toBe(false);
  expect(isUploadable(file("录屏.mp4", "video/quicktime", 10 * MB))).toBe(false);
  // A big file that is no MP4/MOV video is not cut: judged as itself.
  expect(isUploadable(file("录音.amr", "", 60 * MB))).toBe(false);
});

test("a file the network dropped is held, and goes up again as it is on retry", async () => {
  FakeXhr.outcomes = ["network", "ok"];
  const ctx = context();
  const file = lecture();
  await startUpload(file, ctx);
  expect(uploadsNow()).toMatchObject({ progress: null, error: null, held: { sent: false } });
  expect(ctx.created).toEqual([]);

  await retryUpload(ctx);
  // The very same bytes, sent a second time; nothing was picked or prepared again.
  expect(FakeXhr.sent).toEqual([file, file]);
  expect(ctx.created.map((r) => r.video.id)).toEqual(["v_new"]);
  expect(uploadsNow()).toEqual({ progress: null, error: null, held: null });
});

test("once the bytes are across, a retry only makes the video", async () => {
  answers["/api/videos"] = [refused("limit_reached", 429)];
  const ctx = context();
  await startUpload(lecture(), ctx);
  expect(uploadsNow().held).toMatchObject({ sent: true });

  await retryUpload(ctx);
  expect(FakeXhr.sent.length).toBe(1);
  expect(paths()).toEqual(["/api/uploads", "/api/videos", "/api/videos"]);
  expect(posts.at(-1)?.body).toMatchObject({ kind: "upload", uploadId: "up1", title: "讲座" });
  expect(ctx.created.length).toBe(1);
});

test("a refusal that sending again cannot change lets go of the file", async () => {
  answers["/api/uploads"] = [refused("payload_too_large", 413)];
  const ctx = context();
  await startUpload(lecture(), ctx);
  const state = uploadsNow();
  expect(state.held).toBeNull();
  expect(state.error).toContain("上传失败");
  // Nothing to send again.
  await retryUpload(ctx);
  expect(paths()).toEqual(["/api/uploads"]);
});

test("the tab asks before closing exactly while a file is on its way", async () => {
  FakeXhr.outcomes = ["wait"];
  const ctx = context();
  expect(unloadGuards).toBe(0);
  const run = startUpload(lecture(), ctx);
  while (FakeXhr.open.length === 0) await Bun.sleep(1);
  expect(unloadGuards).toBe(1);
  expect(uploadsNow().progress).toMatchObject({ phase: "uploading" });
  // A second file picked meanwhile is not started over the first.
  await startUpload(lecture(), ctx);
  expect(FakeXhr.sent.length).toBe(1);

  FakeXhr.open[0]?.finish("ok");
  await run;
  expect(unloadGuards).toBe(0);
  expect(ctx.created.length).toBe(1);
});

test("cancelling stops the upload and keeps nothing", async () => {
  FakeXhr.outcomes = ["wait"];
  const ctx = context();
  const run = startUpload(lecture(), ctx);
  while (FakeXhr.open.length === 0) await Bun.sleep(1);
  cancelUpload();
  await run;
  expect(uploadsNow()).toEqual({ progress: null, error: null, held: null });
  expect(unloadGuards).toBe(0);
  expect(ctx.created).toEqual([]);
});
