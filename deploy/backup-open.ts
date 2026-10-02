// The restore drill, run by the owner on their own computer with a backup downloaded from the bucket:
//   bun deploy/backup-open.ts verbatim-20261002-040012.tar.gz.age ~/verbatim-backup-key.txt [--keep <dir>]
// Decrypts into a new private temp directory, unpacks, checks the database and prints what is
// there, then deletes everything — unless --keep names a new directory to move the files into.
import { Database } from "bun:sqlite";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Decrypter } from "age-encryption";

class Stop extends Error {}

function usage(): never {
  console.error("用法：bun deploy/backup-open.ts <备份.tar.gz.age> <私钥文件> [--keep <新目录>]");
  process.exit(2);
}

function treeSize(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = treeSize(path);
      files += inner.files;
      bytes += inner.bytes;
    } else if (entry.isFile()) {
      files += 1;
      bytes += statSync(path).size;
    }
  }
  return { files, bytes };
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Prints what the unpacked backup holds; false when it could not restore a server. */
function inspect(out: string): boolean {
  let ok = true;
  console.log(`包含：${readdirSync(out).sort().join("、")}`);

  const dbFile = join(out, "verbatim.db");
  if (existsSync(dbFile)) {
    const db = new Database(dbFile, { readonly: true });
    const check = db.query("PRAGMA integrity_check").values().flat().join("; ");
    ok &&= check === "ok";
    console.log(`数据库 verbatim.db：${mb(statSync(dbFile).size)}，完整性检查 ${check}`);
    for (const [table, label] of [
      ["user", "用户"],
      ["videos", "视频"],
      ["transcripts", "转录"],
      ["notes", "笔记"],
    ] as const) {
      try {
        const row = db.query(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number };
        console.log(`  ${label}：${row.n}`);
      } catch {
        console.log(`  ${label}：没有这张表`);
      }
    }
    db.close();
  } else {
    ok = false;
    console.log("数据库 verbatim.db：缺失");
  }

  const secretFile = join(out, "secret.key");
  if (existsSync(secretFile)) {
    const length = Buffer.from(readFileSync(secretFile, "utf8").trim(), "base64").length;
    ok &&= length >= 32;
    console.log(`secret.key：${length >= 32 ? "有效" : `无效（只有 ${length} 字节）`}`);
  } else {
    ok = false;
    console.log("secret.key：缺失（没有它，保存的服务商 Key 和登录状态都恢复不了）");
  }

  const coversDir = join(out, "covers");
  if (existsSync(coversDir)) {
    const covers = treeSize(coversDir);
    console.log(`封面 covers/：${covers.files} 个，${mb(covers.bytes)}`);
  } else {
    console.log("封面 covers/：没有（缺了也能用，worker 会重新补封面）");
  }
  console.log("音频不在异地备份里：需要时重新转录或重新上传。");
  return ok;
}

const args = process.argv.slice(2);
const keepAt = args.indexOf("--keep");
if (keepAt >= 0 && !args[keepAt + 1]) usage();
const keepDir = keepAt >= 0 ? resolve(args[keepAt + 1] ?? "") : null;
const [archiveArg, keyArg] = args.filter(
  (_, i) => keepAt < 0 || (i !== keepAt && i !== keepAt + 1),
);
if (!archiveArg || !keyArg) usage();
if (keepDir && existsSync(keepDir)) {
  console.error(`${keepDir} 已经存在；--keep 需要一个还不存在的目录`);
  process.exit(2);
}
const archive = resolve(archiveArg);
const identity = readFileSync(resolve(keyArg), "utf8")
  .split(/\r?\n/)
  .map((line) => line.trim())
  .find((line) => line.startsWith("AGE-SECRET-KEY-"));
if (!identity) {
  console.error(`${keyArg} 里没有 age 私钥（以 AGE-SECRET-KEY- 开头的一行）`);
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), "verbatim-restore-"));
try {
  const tarball = join(work, "backup.tar.gz");
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  try {
    await Bun.write(tarball, new Response(await decrypter.decrypt(Bun.file(archive).stream())));
  } catch (error) {
    throw new Stop(`解不开：私钥和这份备份不是一对，或者文件不完整（${(error as Error).message}）`);
  }
  const out = join(work, "out");
  mkdirSync(out, { mode: 0o700 });
  const tar = Bun.spawnSync(["tar", "-xzf", tarball, "-C", out], { stderr: "pipe" });
  if (!tar.success) throw new Stop(`解包失败：${tar.stderr.toString().trim()}`);
  rmSync(tarball);

  console.log(`已解密并解包：${archive}\n`);
  const ok = inspect(out);
  if (keepDir) {
    try {
      renameSync(out, keepDir);
    } catch {
      cpSync(out, keepDir, { recursive: true });
    }
    console.log(`\n文件保留在 ${keepDir}。里面有 secret.key 明文，用完请删除：rm -rf "${keepDir}"`);
  } else {
    console.log("\n检查完毕，解出的文件已全部删除。");
  }
  console.log(ok ? "结果：这份备份可以用来恢复。" : "结果：这份备份有问题，见上面。");
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Stop ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
