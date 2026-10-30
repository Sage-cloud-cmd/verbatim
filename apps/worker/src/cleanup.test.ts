import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allSegments,
  claimNextJob,
  coverFile,
  type DataPaths,
  type Db,
  dataPaths,
  enqueueJob,
  findMediaFile,
  findUpload,
  finishJob,
  insertInvite,
  insertUpload,
  insertUploadLink,
  openDatabase,
  recordInviteUse,
  recordTranscript,
  saveMediaFile,
  setMediaRetentionDays,
  user,
  videos,
} from "@verbatim/db";
import { cleanUp } from "./cleanup";

const DAY = 86_400_000;
let dir: string;
let db: Db;
let paths: DataPaths;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-cleanup-"));
  db = openDatabase(":memory:");
  paths = dataPaths(dir);
  db.insert(user).values({ id: "u", name: "u", email: "u@example.test" }).run();
});
afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

function video(id: string) {
  const at = new Date();
  db.insert(videos)
    .values({ id, userId: "u", platform: "upload", title: id, createdAt: at, updatedAt: at })
    .run();
}

function file(...parts: string[]) {
  const path = join(...parts);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "x");
  return path;
}

/** Kept audio saved at `savedAt`; `expiresAt` is the column the old rule read. */
function keptAudio(id: string, savedAt: number, expiresAt: number) {
  file(paths.media, id, "audio.mp3");
  saveMediaFile(db, {
    videoId: id,
    path: `${id}/audio.mp3`,
    mime: "audio/mpeg",
    bytes: 1,
    expiresAt: new Date(expiresAt),
    createdAt: new Date(savedAt),
  });
}

/** Sets a file's or folder's modification time (what the sweeps go by). */
function age(path: string, at: number) {
  utimesSync(path, at / 1000, at / 1000);
}

test("audio past the default 30 days and abandoned files go; text, live audio and pending originals stay", () => {
  const now = Date.now() + 8 * DAY;
  for (const id of ["old", "fresh", "pending"]) video(id);
  recordTranscript(
    db,
    { id: "old", userId: "u" },
    {
      origin: "asr",
      engine: null,
      language: null,
      segments: [{ startMs: 0, endMs: 1, text: "文字永远保留" }],
    },
  );
  keptAudio("old", now - 30 * DAY - 1, now + DAY);
  keptAudio("fresh", now - 29 * DAY, now + DAY);
  const pendingOriginal = file(paths.sources, "pending", "talk.mp3");
  enqueueJob(db, { videoId: "pending", userId: "u", kind: "transcribe" });
  const orphanOriginal = file(paths.sources, "deleted-video", "talk.mp3");
  const upload = file(paths.uploads, "up.part");
  insertUpload(db, {
    id: "up",
    userId: "u",
    filename: "a.mp3",
    contentType: "audio/mpeg",
    sizeBytes: 1,
    receivedBytes: 1,
    path: upload,
    expiresAt: new Date(now - 1),
    createdAt: new Date(),
  });

  cleanUp(db, paths, { now });

  expect(existsSync(join(paths.media, "old"))).toBe(false);
  expect(findMediaFile(db, "old")).toBeUndefined();
  expect(allSegments(db, "old").map((s) => s.text)).toEqual(["文字永远保留"]);
  expect(existsSync(join(paths.media, "fresh", "audio.mp3"))).toBe(true);
  expect(findMediaFile(db, "fresh")).toBeDefined();
  expect(existsSync(pendingOriginal)).toBe(true);
  expect(existsSync(orphanOriginal)).toBe(false);
  expect(existsSync(upload)).toBe(false);
  expect(findUpload(db, "u", "up")).toBeUndefined();
});

test("the retention an admin sets applies to audio already kept: shorter deletes, longer keeps", () => {
  const now = Date.now();
  const kept = (id: string) =>
    existsSync(join(paths.media, id, "audio.mp3")) && !!findMediaFile(db, id);
  // Saved under an earlier retention: the column says long gone or a century away; neither counts.
  for (const [id, daysOld] of [
    ["a", 100],
    ["b", 40],
    ["c", 10],
  ] as const) {
    video(id);
    keptAudio(id, now - daysOld * DAY, id === "a" ? now - 70 * DAY : now + 36_500 * DAY);
  }
  setMediaRetentionDays(db, null);
  cleanUp(db, paths, { now });
  setMediaRetentionDays(db, 180);
  cleanUp(db, paths, { now });
  expect(["a", "b", "c"].map(kept)).toEqual([true, true, true]);

  setMediaRetentionDays(db, 90);
  cleanUp(db, paths, { now });
  expect(["a", "b", "c"].map(kept)).toEqual([false, true, true]);

  // Shortened, then lengthened again before the hourly cleanup ran: nothing is lost.
  setMediaRetentionDays(db, 30);
  setMediaRetentionDays(db, 90);
  cleanUp(db, paths, { now });
  expect(["b", "c"].map(kept)).toEqual([true, true]);

  setMediaRetentionDays(db, 30);
  cleanUp(db, paths, { now });
  expect(["b", "c"].map(kept)).toEqual([false, true]);
});

test("the original of a failed transcription stays as long as the retention, 30 days while audio is kept for good", () => {
  const now = Date.now();
  const failedOriginal = (id: string, daysOld: number) => {
    video(id);
    enqueueJob(db, { videoId: id, userId: "u", kind: "transcribe" });
    const job = claimNextJob(db, "w", 60_000);
    finishJob(db, job?.id ?? "", "w", { state: "failed", code: "asr_failed", detail: null });
    const path = file(paths.sources, id, "talk.mp3");
    age(join(paths.sources, id), now - daysOld * DAY);
    return path;
  };
  const originals = [
    failedOriginal("d29", 29),
    failedOriginal("d31", 31),
    failedOriginal("d100", 100),
  ];
  const there = () => originals.map((path) => existsSync(path));
  setMediaRetentionDays(db, 180);
  cleanUp(db, paths, { now });
  expect(there()).toEqual([true, true, true]);
  setMediaRetentionDays(db, 90);
  cleanUp(db, paths, { now });
  expect(there()).toEqual([true, true, false]);
  setMediaRetentionDays(db, null);
  cleanUp(db, paths, { now });
  expect(there()).toEqual([true, false, false]);
});

test("covers of deleted videos are swept; a live video's cover and one just written stay", () => {
  const now = Date.now();
  video("live");
  const live = file(coverFile(paths, "live"));
  const orphan = file(coverFile(paths, "deleted"));
  const fresh = file(coverFile(paths, "being-saved"));
  for (const path of [live, orphan]) age(path, now - 2 * 3_600_000);
  cleanUp(db, paths, { now });
  expect(existsSync(live)).toBe(true);
  expect(existsSync(orphan)).toBe(false);
  expect(existsSync(fresh)).toBe(true);
});

test("upload links go a few days after they expire, used or not; younger ones stay", () => {
  const now = Date.now();
  const link = (id: string, expiredDaysAgo: number, used: boolean) =>
    insertUploadLink(db, {
      id,
      userId: "u",
      codeHash: id,
      title: null,
      uploadId: null,
      usedAt: used ? new Date(now - (expiredDaysAgo + 1) * DAY + 3_600_000) : null,
      videoId: null,
      createdAt: new Date(now - (expiredDaysAgo + 1) * DAY),
      expiresAt: new Date(now - expiredDaysAgo * DAY),
    });
  link("open", -0.5, false);
  link("used-today", -0.5, true);
  link("expired-yesterday", 1, false);
  link("expired-long-ago", 4, false);
  link("used-long-ago", 4, true);
  cleanUp(db, paths, { now });
  const left = db.$client
    .query("SELECT id FROM upload_links ORDER BY id")
    .all()
    .map((row) => (row as { id: string }).id);
  expect(left).toEqual(["expired-yesterday", "open", "used-today"]);
});

test("invitations go a month after they expired or were stopped, also one that people joined through", () => {
  const now = Date.now();
  const invite = (id: string, expiredDaysAgo: number, stoppedDaysAgo: number | null = null) =>
    insertInvite(db, {
      id,
      createdBy: "u",
      codeHash: id,
      codeCipher: id,
      note: null,
      maxUses: 10,
      uses: 0,
      createdAt: new Date(now - 60 * DAY),
      expiresAt: new Date(now - expiredDaysAgo * DAY),
      revokedAt: stoppedDaysAgo === null ? null : new Date(now - stoppedDaysAgo * DAY),
    });
  invite("open", -5);
  invite("expired-29", 29);
  invite("expired-31", 31);
  invite("stopped-29", -5, 29);
  invite("stopped-31", -5, 31);
  db.insert(user).values({ id: "friend", name: "f", email: "f@example.test" }).run();
  recordInviteUse(db, {
    inviteId: "expired-31",
    userId: "friend",
    usedAt: new Date(now - 40 * DAY),
  });
  cleanUp(db, paths, { now });
  const left = db.$client
    .query("SELECT id FROM invites ORDER BY id")
    .all()
    .map((row) => (row as { id: string }).id);
  expect(left).toEqual(["expired-29", "open", "stopped-29"]);
});
