import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ApiError,
  type Limits,
  type MediaCleared,
  type MyStorage,
  type Platform,
  SystemStatus,
  type VideoDetail,
} from "@verbatim/contract";
import {
  claimNextJob,
  enqueueJob,
  findMediaFile,
  finishJob,
  recordTranscript,
  saveMediaFile,
  videos,
} from "@verbatim/db";
import { testServer } from "./testing";

const DAY = 86_400_000;
let server: ReturnType<typeof testServer>;

beforeEach(() => {
  server = testServer();
});
afterEach(() => server.cleanup());

function addVideo(userId: string, id: string, platform: Platform = "upload") {
  const at = new Date();
  server.db
    .insert(videos)
    .values({ id, userId, platform, title: id, createdAt: at, updatedAt: at })
    .run();
}

/** A transcribed video whose audio was kept `daysAgo`, `bytes` long. */
function withKeptAudio(
  userId: string,
  id: string,
  { bytes = 100, daysAgo = 1, platform = "upload" as Platform } = {},
) {
  addVideo(userId, id, platform);
  enqueueJob(server.db, { videoId: id, userId, kind: "transcribe" });
  const job = claimNextJob(server.db, "w", 60_000);
  finishJob(server.db, job?.id ?? "", "w", { state: "succeeded" });
  recordTranscript(
    server.db,
    { id, userId },
    {
      origin: "asr",
      engine: null,
      language: null,
      segments: [{ startMs: 0, endMs: 1_000, text: "文字留着" }],
    },
  );
  mkdirSync(join(server.paths.media, id), { recursive: true });
  writeFileSync(join(server.paths.media, id, "audio.m4a"), new Uint8Array(bytes));
  const savedAt = new Date(Date.now() - daysAgo * DAY);
  saveMediaFile(server.db, {
    videoId: id,
    path: `${id}/audio.m4a`,
    mime: "audio/mp4",
    bytes,
    expiresAt: savedAt,
    createdAt: savedAt,
  });
  return savedAt;
}

/** The original of an upload, not transcribed yet (or failed). */
function withOriginal(id: string, bytes: number) {
  mkdirSync(join(server.paths.sources, id), { recursive: true });
  writeFileSync(join(server.paths.sources, id, "talk.mp4"), new Uint8Array(bytes));
}

const hasAudio = (id: string) =>
  existsSync(join(server.paths.media, id)) || existsSync(join(server.paths.sources, id));

async function call<T>(cookie: string, method: string, path: string, json?: unknown) {
  const response = await server.request(path, { method, cookie, json });
  return { status: response.status, body: (await response.json()) as T };
}

test("audio stays 30 days until an admin chooses; the choice applies at once to audio already kept", async () => {
  const admin = await server.signedIn("admin");
  const member = await server.signedIn("member");
  const old = withKeptAudio(member.id, "old", { daysAgo: 40 });
  const detail = async () =>
    (await call<VideoDetail>(member.cookie, "GET", "/api/videos/old")).body;
  const retention = async () =>
    (await call<Limits>(member.cookie, "GET", "/api/limits")).body.mediaRetentionDays;
  const choose = (who: { cookie: string }, days: number | null) =>
    call<SystemStatus>(who.cookie, "PUT", "/api/admin/settings", { mediaRetentionDays: days });

  expect(await retention()).toBe(30);
  expect(await detail()).toMatchObject({ media: { available: false }, transcribeAgain: false });
  expect((await server.request("/api/videos/old/media", { cookie: member.cookie })).status).toBe(
    404,
  );

  expect((await choose(member, null)).status).toBe(403);
  expect((await choose(admin, 45)).status).toBe(400);
  const longer = await choose(admin, 90);
  expect(longer.status).toBe(200);
  expect(longer.body.mediaRetentionDays).toBe(90);
  expect(await retention()).toBe(90);
  expect(await detail()).toMatchObject({
    media: { available: true, expiresAt: new Date(old.getTime() + 90 * DAY).toISOString() },
    transcribeAgain: true,
  });
  expect((await server.request("/api/videos/old/media", { cookie: member.cookie })).status).toBe(
    200,
  );

  await choose(admin, null);
  expect(await retention()).toBeNull();
  expect((await detail()).media).toEqual({ available: true, expiresAt: null });
  expect((await call<MyStorage>(member.cookie, "GET", "/api/me/storage")).body).toEqual({
    videos: 1,
    audioFiles: 1,
    audioBytes: 100,
    mediaRetentionDays: null,
  });

  await choose(admin, 30);
  expect((await detail()).media.available).toBe(false);
});

test("people delete their own audio, one video or all; text stays, and a video being transcribed keeps its audio", async () => {
  const alice = await server.signedIn("member");
  const bob = await server.signedIn("member");
  withKeptAudio(alice.id, "a-upload", { bytes: 1_000 });
  withKeptAudio(alice.id, "a-douyin", { bytes: 500, platform: "douyin" });
  withKeptAudio(alice.id, "a-running", { bytes: 50, platform: "bilibili" });
  withKeptAudio(bob.id, "b-upload", { bytes: 700 });
  addVideo(alice.id, "a-failed");
  withOriginal("a-failed", 300);
  enqueueJob(server.db, { videoId: "a-failed", userId: alice.id, kind: "transcribe" });
  const failed = claimNextJob(server.db, "w", 60_000);
  finishJob(server.db, failed?.id ?? "", "w", {
    state: "failed",
    code: "asr_failed",
    detail: null,
  });
  // Transcribed again: running, and the next one waiting.
  enqueueJob(server.db, { videoId: "a-running", userId: alice.id, kind: "transcribe" });
  claimNextJob(server.db, "w", 60_000);
  addVideo(alice.id, "a-queued");
  withOriginal("a-queued", 200);
  enqueueJob(server.db, { videoId: "a-queued", userId: alice.id, kind: "transcribe" });
  const mine = async () => (await call<MyStorage>(alice.cookie, "GET", "/api/me/storage")).body;
  expect(await mine()).toEqual({
    videos: 5,
    audioFiles: 5,
    audioBytes: 2_050,
    mediaRetentionDays: 30,
  });

  // Someone else's video is exactly a missing one, and keeps its audio.
  const foreign = await call<ApiError>(bob.cookie, "DELETE", "/api/videos/a-upload/media");
  const missing = await call<ApiError>(bob.cookie, "DELETE", "/api/videos/nope/media");
  expect(foreign).toEqual(missing);
  expect(foreign.status).toBe(404);
  expect(hasAudio("a-upload")).toBe(true);

  const busy = await call<ApiError>(alice.cookie, "DELETE", "/api/videos/a-queued/media");
  expect(busy.status).toBe(409);
  expect(busy.body.error.message).toContain("正在转录");
  expect(hasAudio("a-queued")).toBe(true);

  const one = await call<MediaCleared>(alice.cookie, "DELETE", "/api/videos/a-upload/media");
  expect(one).toEqual({ status: 200, body: { files: 1, bytes: 1_000, skipped: 0 } });
  expect(hasAudio("a-upload")).toBe(false);
  expect(findMediaFile(server.db, "a-upload")).toBeUndefined();
  const again = await call<MediaCleared>(alice.cookie, "DELETE", "/api/videos/a-upload/media");
  expect(again.body).toEqual({ files: 0, bytes: 0, skipped: 0 });
  const upload = (await call<VideoDetail>(alice.cookie, "GET", "/api/videos/a-upload")).body;
  expect(upload).toMatchObject({
    media: { available: false, expiresAt: null },
    transcribeAgain: false,
    transcript: { state: "ready" },
  });
  const text = await call<{ segments: { text: string }[] }>(
    alice.cookie,
    "GET",
    "/api/videos/a-upload/transcript",
  );
  expect(text.body.segments.map((s) => s.text)).toEqual(["文字留着"]);

  const all = await call<MediaCleared>(alice.cookie, "DELETE", "/api/me/media");
  expect(all.body).toEqual({ files: 2, bytes: 800, skipped: 2 });
  expect(["a-douyin", "a-failed", "a-queued", "a-running"].map(hasAudio)).toEqual([
    false,
    false,
    true,
    true,
  ]);
  expect(await mine()).toMatchObject({ audioFiles: 2, audioBytes: 250 });
  for (const id of ["a-douyin", "a-failed"]) {
    expect((await call<VideoDetail>(alice.cookie, "GET", `/api/videos/${id}`)).body).toMatchObject({
      transcribeAgain: false,
    });
  }
  expect(hasAudio("b-upload")).toBe(true);
});

test("admins delete one person's audio or everyone's; members cannot", async () => {
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn("member");
  const bob = await server.signedIn("member");
  withKeptAudio(alice.id, "a1", { bytes: 10 });
  withKeptAudio(alice.id, "a2", { bytes: 20 });
  withKeptAudio(bob.id, "b1", { bytes: 40 });
  addVideo(bob.id, "b2");
  withOriginal("b2", 80);

  for (const [method, path] of [
    ["DELETE", `/api/admin/users/${bob.id}/media`],
    ["DELETE", "/api/admin/media"],
    ["GET", "/api/admin/system"],
  ] as const) {
    expect({ path, status: (await call(alice.cookie, method, path)).status }).toEqual({
      path,
      status: 403,
    });
  }
  expect(["a1", "a2", "b1", "b2"].map(hasAudio)).toEqual([true, true, true, true]);
  expect((await call(admin.cookie, "DELETE", "/api/admin/users/nobody/media")).status).toBe(404);

  const person = await call<MediaCleared>(
    admin.cookie,
    "DELETE",
    `/api/admin/users/${alice.id}/media`,
  );
  expect(person.body).toEqual({ files: 2, bytes: 30, skipped: 0 });
  expect(["a1", "a2", "b1", "b2"].map(hasAudio)).toEqual([false, false, true, true]);

  const everyone = await call<MediaCleared>(admin.cookie, "DELETE", "/api/admin/media");
  expect(everyone.body).toEqual({ files: 2, bytes: 120, skipped: 0 });
  expect(["b1", "b2"].map(hasAudio)).toEqual([false, false]);
  expect((await call<MediaCleared>(admin.cookie, "DELETE", "/api/admin/media")).body).toEqual({
    files: 0,
    bytes: 0,
    skipped: 0,
  });
});

test("the admin page lists every account by audio size, and what each shorter retention would delete", async () => {
  const admin = await server.signedIn("admin");
  const alice = await server.signedIn("member");
  const bob = await server.signedIn("member");
  const idle = await server.signedIn("member");
  await server.request(`/api/admin/users/${idle.id}`, {
    method: "PATCH",
    cookie: admin.cookie,
    json: { disabled: true },
  });
  await call(admin.cookie, "PUT", "/api/admin/settings", { mediaRetentionDays: null });
  withKeptAudio(bob.id, "b-200", { bytes: 500, daysAgo: 200 });
  addVideo(bob.id, "b-new");
  withOriginal("b-new", 300);
  withKeptAudio(alice.id, "a-100", { bytes: 2_000, daysAgo: 100 });
  withKeptAudio(alice.id, "a-40", { bytes: 1_000, daysAgo: 40 });
  withKeptAudio(alice.id, "a-10", { bytes: 4, daysAgo: 10 });

  const { status, body } = await call<SystemStatus>(admin.cookie, "GET", "/api/admin/system");
  expect(status).toBe(200);
  expect(SystemStatus.parse(body)).toEqual(body);
  const rows = body.users.map((u) => [u.email, u.disabled, u.videos, u.audioFiles, u.audioBytes]);
  expect(rows.slice(0, 2)).toEqual([
    [alice.email, false, 3, 3, 3_004],
    [bob.email, false, 2, 2, 800],
  ]);
  // Every account, with nothing too.
  expect(rows.slice(2).sort()).toEqual(
    [
      [admin.email, false, 0, 0, 0],
      [idle.email, true, 0, 0, 0],
    ].sort(),
  );
  expect(body.audioOlderThan).toEqual([
    { days: 30, files: 3, bytes: 3_500 },
    { days: 90, files: 2, bytes: 2_500 },
    { days: 180, files: 1, bytes: 500 },
  ]);
  expect(body.mediaRetentionDays).toBeNull();
  expect(body.storage).toMatchObject({ audioFiles: 5, audioBytes: 3_804 });
});
