import { Database } from "bun:sqlite";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as authSchema from "./auth-schema";
import * as domainSchema from "./schema";

export const authTables = authSchema;
export const tables = { ...domainSchema, ...authSchema };
export type Tables = typeof tables;

export type Db = BunSQLiteDatabase<Tables> & { $client: Database };
/** A database handle or an open transaction; data-access functions accept either. */
export type Conn = BaseSQLiteDatabase<"sync", void, Tables>;

const migrationsFolder = `${import.meta.dir}/../drizzle`;

/**
 * Opens (creating if needed) the SQLite database and brings its schema up to date.
 * The API and the worker may start together: drizzle reads the applied version before taking the
 * write lock, so the loser of that race fails on "table exists" and simply retries against the
 * now-migrated file.
 */
export function openDatabase(path: string): Db {
  const sqlite = new Database(path, { create: true, strict: true });
  sqlite.run("PRAGMA busy_timeout = 5000");
  if (path !== ":memory:") sqlite.run("PRAGMA journal_mode = WAL");
  sqlite.run("PRAGMA synchronous = NORMAL");
  sqlite.run("PRAGMA foreign_keys = ON");
  const db = drizzle({ client: sqlite, schema: tables });
  for (let attempt = 1; ; attempt++) {
    try {
      migrate(db, { migrationsFolder });
      return db;
    } catch (error) {
      if (attempt >= 3) {
        sqlite.close();
        throw error;
      }
    }
  }
}
