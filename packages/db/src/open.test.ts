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

/** The migrations as they were when `lastTag` shipped: the files and journal entries up to it. */
function migrationsAsOf(lastTag: string): string {
  const shipped = join(dir, `drizzle-${lastTag}`);
  mkdirSync(join(shipped, "meta"), { recursive: true });
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8"));
  const last = journal.entries.findIndex((entry: { tag: string }) => entry.tag === lastTag);
  if (last < 0) throw new Error(`no migration ${lastTag}`);
  journal.entries = journal.entries.slice(0, last + 1);
  writeFileSync(join(shipped, "meta/_journal.json"), JSON.stringify(journal));
  for (const { tag } of journal.entries) {
    copyFileSync(join(MIGRATIONS, `${tag}.sql`), join(shipped, `${tag}.sql`));
  }
  return shipped;
}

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
  const old = new Database(path, { create: true, strict: true });
  migrate(drizzle({ client: old }), { migrationsFolder: migrationsAsOf("0002_job_draft") });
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

test("0010 signs everyone out once: sessions go, everything else stays, later sessions are kept", () => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-db-"));
  const path = join(dir, "v.db");
  const old = new Database(path, { create: true, strict: true });
  migrate(drizzle({ client: old }), {
    migrationsFolder: migrationsAsOf("0009_transcript_so_far"),
  });
  old.run("INSERT INTO user (id, name, email) VALUES ('u', 'U', 'u@example.test')");
  old.run(
    "INSERT INTO account (id, account_id, provider_id, user_id, password, updated_at) " +
      "VALUES ('a', 'u', 'credential', 'u', 'salt:hash', 0)",
  );
  for (const id of ["s1", "s2"]) {
    old.run(
      "INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES (?, ?, ?, 0, 'u')",
      [id, Date.now() + 86_400_000, `token-${id}`],
    );
  }
  for (const kind of ["mcp", "extension"]) {
    old.run(
      "INSERT INTO access_tokens (id, user_id, kind, name, token_hash, start, created_at) " +
        "VALUES (?, 'u', ?, 'n', ?, 'vbt_', 0)",
      [`t-${kind}`, kind, `hash-${kind}`],
    );
  }
  old.run(
    "INSERT INTO videos (id, user_id, platform, title, created_at, updated_at) " +
      "VALUES ('v', 'u', 'upload', 'T', 0, 0)",
  );
  const kept = ["user", "account", "access_tokens", "videos"];
  const rows = (db: Database, table: string) =>
    db.query(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
  const before = kept.map((table) => rows(old, table));
  old.close();

  const upgraded = openDatabase(path);
  expect(rows(upgraded.$client, "session")).toEqual([]);
  // Columns later migrations add (videos.series_id…) are left out: what was there stays as it was.
  const asBefore = (table: string, i: number) =>
    rows(upgraded.$client, table).map((row, j) =>
      Object.fromEntries(
        Object.keys((before[i]?.[j] ?? {}) as object).map((key) => [
          key,
          (row as Record<string, unknown>)[key],
        ]),
      ),
    );
  expect(kept.map(asBefore)).toEqual(before);
  // Once: a session made after the release is still there the next time the database is opened.
  upgraded.$client.run(
    "INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('s3', 0, 't3', 0, 'u')",
  );
  upgraded.$client.close();
  const again = openDatabase(path);
  expect(rows(again.$client, "session")).toHaveLength(1);
  again.$client.close();
});

test("0011 moves saved 百炼 speech slots on 3.0 to 3.1 and touches nothing else", () => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-db-"));
  const path = join(dir, "v.db");
  const old = new Database(path, { create: true, strict: true });
  migrate(drizzle({ client: old }), {
    migrationsFolder: migrationsAsOf("0010_sign_everyone_out"),
  });
  for (const id of ["u", "w"]) {
    old.run("INSERT INTO user (id, name, email) VALUES (?, ?, ?)", [id, id, `${id}@example.test`]);
  }
  const slots: [string, string, string, string][] = [
    ["u", "asr_primary", "dashscope", "qwen-audio-3.0-asr-flash"],
    ["u", "asr_backup", "siliconflow", "Qwen/Qwen3-ASR-1.7B"],
    ["u", "llm", "dashscope", "qwen3.8-max"],
    ["w", "asr_primary", "openai_compatible", "qwen-audio-3.0-asr-flash"],
    ["w", "asr_backup", "dashscope", "qwen-audio-3.0-asr-flash"],
  ];
  for (const [user, slot, provider, model] of slots) {
    old.run(
      "INSERT INTO provider_settings (user_id, slot, provider, model, api_key_cipher, key_hint, updated_at) " +
        "VALUES (?, ?, ?, ?, 'cipher', 'hint', 0)",
      [user, slot, provider, model],
    );
  }
  old.close();

  const upgraded = openDatabase(path);
  const after = upgraded.$client
    .query<{ user_id: string; slot: string; model: string; api_key_cipher: string }, []>(
      "SELECT user_id, slot, model, api_key_cipher FROM provider_settings ORDER BY user_id, slot",
    )
    .all();
  expect(after).toEqual([
    { user_id: "u", slot: "asr_backup", model: "Qwen/Qwen3-ASR-1.7B", api_key_cipher: "cipher" },
    {
      user_id: "u",
      slot: "asr_primary",
      model: "qwen-audio-3.1-asr-flash",
      api_key_cipher: "cipher",
    },
    { user_id: "u", slot: "llm", model: "qwen3.8-max", api_key_cipher: "cipher" },
    {
      user_id: "w",
      slot: "asr_backup",
      model: "qwen-audio-3.1-asr-flash",
      api_key_cipher: "cipher",
    },
    {
      user_id: "w",
      slot: "asr_primary",
      model: "qwen-audio-3.0-asr-flash",
      api_key_cipher: "cipher",
    },
  ]);
  upgraded.$client.close();
});
