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
  insertUpload,
  openDatabase,
  recordTranscript,
  saveMediaFile,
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

test("expired audio and abandoned files go; text, live audio and pending originals stay", () => {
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
  keptAudio("old", now - 7 * DAY - 1, now - 1);
  keptAudio("fresh", now - 6 * DAY, now + DAY);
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

  cleanUp(db, paths, { mediaRetentionMs: 7 * DAY, now });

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

test("audio stays for good without a retention; one set later applies to audio already kept", () => {
  const now = Date.now();
  for (const id of ["a", "b"]) video(id);
  // Saved long ago: under a 7-day retention then (its column says expired), under none now.
  keptAudio("a", now - 400 * DAY, now - 393 * DAY);
  cleanUp(db, paths, { mediaRetentionMs: null, now });
  expect(existsSync(join(paths.media, "a", "audio.mp3"))).toBe(true);
  expect(findMediaFile(db, "a")).toBeDefined();

  // Saved while kept for good (its column says a century), then a retention is set.
  keptAudio("b", now - 8 * DAY, now + 36_500 * DAY);
  cleanUp(db, paths, { mediaRetentionMs: 7 * DAY, now });
  expect(existsSync(join(paths.media, "b"))).toBe(false);
  expect(findMediaFile(db, "b")).toBeUndefined();
});

test("the original of a failed transcription stays 30 days without a retention, else the retention", () => {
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
  const recent = failedOriginal("recent", 29);
  const old = failedOriginal("old", 31);
  cleanUp(db, paths, { mediaRetentionMs: null, now });
  expect(existsSync(recent)).toBe(true);
  expect(existsSync(old)).toBe(false);

  cleanUp(db, paths, { mediaRetentionMs: 7 * DAY, now });
  expect(existsSync(recent)).toBe(false);
});

test("covers of deleted videos are swept; a live video's cover and one just written stay", () => {
  const now = Date.now();
  video("live");
  const live = file(coverFile(paths, "live"));
  const orphan = file(coverFile(paths, "deleted"));
  const fresh = file(coverFile(paths, "being-saved"));
  for (const path of [live, orphan]) age(path, now - 2 * 3_600_000);
  cleanUp(db, paths, { mediaRetentionMs: null, now });
  expect(existsSync(live)).toBe(true);
  expect(existsSync(orphan)).toBe(false);
  expect(existsSync(fresh)).toBe(true);
});
