import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemStatus } from "@verbatim/contract";
import { dataPaths, openDatabase } from "@verbatim/db";
import { offsiteBackup, systemStatus } from "./system";
import { testServer } from "./testing";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "verbatim-system-"));
  dirs.push(dir);
  return dir;
}

function put(path: string, bytes: number) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, new Uint8Array(bytes));
}

const NOW = Date.parse("2026-10-02T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

function statusFile(offsite: unknown): string {
  const file = join(tempDir(), "status.json");
  writeFileSync(file, JSON.stringify({ local: null, offsite }));
  return file;
}

const attempt = (fields: Record<string, unknown>) => ({
  configured: true,
  lastAttemptAt: hoursAgo(1),
  lastSuccessAt: hoursAgo(1),
  lastError: null,
  object: "verbatim/2026-10/verbatim-20261002-110000.tar.gz.age",
  bytes: 4096,
  ...fields,
});

test("off-site health follows the backup's status file", async () => {
  const health = async (file: string) => (await offsiteBackup(file, NOW)).health;

  expect(await health(join(tempDir(), "missing.json"))).toBe("off");
  expect(await health(statusFile(attempt({ configured: false })))).toBe("off");
  expect(await health(statusFile(attempt({})))).toBe("ok");
  expect(await health(statusFile(attempt({ lastSuccessAt: hoursAgo(35) })))).toBe("ok");
  expect(await health(statusFile(attempt({ lastSuccessAt: hoursAgo(37) })))).toBe("late");
  // Set up, but nothing has gone up yet and nothing failed: the timer has not run.
  expect(
    await health(statusFile(attempt({ lastSuccessAt: null, object: null, bytes: null }))),
  ).toBe("late");
  // A failure wins over an older success, which stays visible.
  const failing = await offsiteBackup(
    statusFile(attempt({ lastSuccessAt: hoursAgo(30), lastError: "存储桶不存在" })),
    NOW,
  );
  expect(failing).toMatchObject({ health: "failing", error: "存储桶不存在", bytes: 4096 });
  expect(failing.lastSuccessAt).toBe(hoursAgo(30));
});

test("a broken status file reads as failing, never as an error", async () => {
  const junk = [
    "not json",
    "{}",
    JSON.stringify({ offsite: attempt({ lastSuccessAt: "yesterday" }) }),
    JSON.stringify({ offsite: attempt({ bytes: -1 }) }),
  ];
  for (const content of junk) {
    const file = join(tempDir(), "status.json");
    writeFileSync(file, content);
    const result = await offsiteBackup(file, NOW);
    expect({ content, health: result.health }).toEqual({ content, health: "failing" });
    expect(result.error).toBeTruthy();
  }
});

test("storage counts audio (kept and originals), covers, the database with its log, and local copies", async () => {
  const dataDir = tempDir();
  put(join(dataDir, "media/v1/audio.m4a"), 1000);
  put(join(dataDir, "media/v2/audio.m4a"), 500);
  put(join(dataDir, "sources/v3/talk.mp4"), 250);
  put(join(dataDir, "covers/v1.jpg"), 200);
  put(join(dataDir, "backups/verbatim-20261001-040000.db"), 100);
  put(join(dataDir, "backups/verbatim-20261002-040500.db"), 100);
  put(join(dataDir, "backups/verbatim-latest.db"), 7);
  put(join(dataDir, "verbatim.db"), 300);
  put(join(dataDir, "verbatim.db-wal"), 30);

  const db = openDatabase(":memory:");
  const status = await systemStatus({
    db,
    paths: dataPaths(dataDir),
    dbFile: join(dataDir, "verbatim.db"),
    now: NOW,
  });
  db.$client.close();

  expect(SystemStatus.parse(status)).toEqual(status);
  expect(status.storage).toMatchObject({
    audioBytes: 1750,
    audioFiles: 3,
    coverBytes: 200,
    databaseBytes: 330,
    backupBytes: 207,
  });
  expect(status.storage.diskTotalBytes).toBeGreaterThan(0);
  expect(status.backups.local).toEqual({ lastAt: "2026-10-02T04:05:00.000Z", count: 2 });
  expect(status.backups.offsite.health).toBe("off");
});

test("only admins read the system status", async () => {
  const server = testServer();
  try {
    const admin = await server.signedIn("admin");
    const member = await server.signedIn("member");
    const path = "/api/admin/system";
    expect((await server.request(path, { cookie: member.cookie })).status).toBe(403);
    const response = await server.request(path, { cookie: admin.cookie });
    expect(response.status).toBe(200);
    expect(SystemStatus.safeParse(await response.json()).success).toBe(true);
  } finally {
    server.cleanup();
  }
});
