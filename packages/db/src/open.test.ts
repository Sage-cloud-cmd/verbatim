import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { openDatabase } from "./open";

const MIGRATIONS = join(import.meta.dir, "../drizzle");

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("an empty file gets every table, and opening it again changes nothing", () => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-db-"));
  const path = join(dir, "v.db");
  const names = (db: ReturnType<typeof openDatabase>) =>
    db.$client
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY name",
      )
      .all()
      .map((r) => r.name);
  const first = openDatabase(path);
  const created = names(first);
  first.$client.close();
  for (const table of [
    "videos",
    "jobs",
    "segments",
    "segments_fts",
    "segments_fts_insert",
    "user",
    "session",
    "access_tokens",
  ]) {
    expect(created).toContain(table);
  }
  const second = openDatabase(path);
  expect(names(second)).toEqual(created);
  expect(second.$client.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  second.$client.close();
});

test("a database migrated up to 0002, as production was, upgrades and keeps its rows", () => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-db-"));
  const path = join(dir, "v.db");
  // The migrations as they were when 0002 shipped: the first three files and journal entries.
  const shipped = join(dir, "drizzle-0002");
  mkdirSync(join(shipped, "meta"), { recursive: true });
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8"));
  journal.entries = journal.entries.slice(0, 3);
  expect(journal.entries.at(-1).tag).toBe("0002_job_draft");
  writeFileSync(join(shipped, "meta/_journal.json"), JSON.stringify(journal));
  for (const { tag } of journal.entries) {
    copyFileSync(join(MIGRATIONS, `${tag}.sql`), join(shipped, `${tag}.sql`));
  }
  const old = new Database(path, { create: true, strict: true });
  migrate(drizzle({ client: old }), { migrationsFolder: shipped });
  old.run(
    "INSERT INTO jobs (id, video_id, user_id, kind, state, created_at, draft) " +
      "VALUES ('j', 'v', 'u', 'notes', 'running', 0, '## 写到一半')",
  );
  old.close();

  const columns = (db: ReturnType<typeof openDatabase>) =>
    db.$client
      .query<{ name: string }, []>("PRAGMA table_info(jobs)")
      .all()
      .map((c) => c.name);
  const upgraded = openDatabase(path);
  expect(columns(upgraded)).toContain("thinking");
  expect(columns(upgraded).filter((name) => name === "draft")).toHaveLength(1);
  expect(upgraded.$client.query("SELECT draft, thinking FROM jobs WHERE id = 'j'").get()).toEqual({
    draft: "## 写到一半",
    thinking: null,
  });
  upgraded.$client.close();
  openDatabase(path).$client.close();
});
