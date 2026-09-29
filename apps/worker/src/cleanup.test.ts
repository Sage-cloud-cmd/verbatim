import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allSegments,
  type DataPaths,
  type Db,
  dataPaths,
  enqueueJob,
  findMediaFile,
  findUpload,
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
  for (const [id, expiresAt] of [
    ["old", now - 1],
    ["fresh", now + DAY],
  ] as const) {
    file(paths.media, id, "audio.mp3");
    saveMediaFile(db, {
      videoId: id,
      path: `${id}/audio.mp3`,
      mime: "audio/mpeg",
      bytes: 1,
      expiresAt: new Date(expiresAt),
      createdAt: new Date(),
    });
  }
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
