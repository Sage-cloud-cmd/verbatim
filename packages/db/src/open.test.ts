import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./open";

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
