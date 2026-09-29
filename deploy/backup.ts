// Daily consistent copy of the database (VACUUM INTO works while api and worker are running).
// Keeps the newest 14. The secret file is not copied: back it up separately, or stored keys and
// sessions cannot be restored.
import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const KEEP = 14;
const dataDir = process.env.VERBATIM_DATA_DIR || "data";
const dbPath = process.env.VERBATIM_DB_PATH || join(dataDir, "verbatim.db");
const dir = join(dataDir, "backups");
mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const target = join(dir, `verbatim-${stamp}.db`);
const db = new Database(dbPath, { readonly: true });
db.run(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
db.close();

const old = readdirSync(dir)
  .filter((name) => /^verbatim-\d{8}-\d{6}\.db$/.test(name))
  .sort()
  .slice(0, -KEEP);
for (const name of old) rmSync(join(dir, name));
console.log(`backup ${target}; removed ${old.length} old`);
