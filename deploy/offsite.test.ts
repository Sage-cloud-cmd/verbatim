import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { offsiteBackup } from "../apps/api/src/system";
import {
  type BackupDeps,
  bucketEndpoint,
  describeFailure,
  offsiteConfig,
  runBackup,
  tarArchive,
  type Upload,
} from "./offsite";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "verbatim-offsite-test-"));
  dirs.push(dir);
  return dir;
}

const KEY_ID = "LTAI5tFakeKeyId0123";
const SECRET = "fake-secret-access-key-0123456789";
const ENDPOINT = "https://s3.oss-ap-southeast-1.aliyuncs.com";
const SECRET_KEY_FILE = `${Buffer.alloc(32, 7).toString("base64")}\n`;

/** A data directory with a database (in WAL mode, like the server's), secret.key and a cover. */
function dataDir(): string {
  const dir = tempDir();
  const db = new Database(join(dir, "verbatim.db"), { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("CREATE TABLE videos (id TEXT PRIMARY KEY, title TEXT)");
  db.run("INSERT INTO videos VALUES ('v1', '北大学霸访谈')");
  db.close();
  writeFileSync(join(dir, "secret.key"), SECRET_KEY_FILE, { mode: 0o600 });
  mkdirSync(join(dir, "covers"));
  writeFileSync(join(dir, "covers", "v1.jpg"), "jpeg bytes");
  return dir;
}

async function identity() {
  const secret = await generateX25519Identity();
  return { secret, recipient: await identityToRecipient(secret) };
}

function offsiteEnv(recipient: string) {
  return {
    VERBATIM_BACKUP_AGE_RECIPIENT: recipient,
    VERBATIM_BACKUP_S3_ENDPOINT: ENDPOINT,
    VERBATIM_BACKUP_S3_REGION: "ap-southeast-1",
    VERBATIM_BACKUP_S3_BUCKET: "verbatim-backup",
    VERBATIM_BACKUP_S3_ACCESS_KEY_ID: KEY_ID,
    VERBATIM_BACKUP_S3_SECRET_ACCESS_KEY: SECRET,
  };
}

/** A bucket on disk: uploads land under `root`, and it reports what it stored. */
function fakeBucket() {
  const root = tempDir();
  const upload: Upload = async (file, key) => {
    const target = join(root, key);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
    return statSync(target).size;
  };
  return { root, upload };
}

function deps(env: Record<string, string>, at: string, overrides: Partial<BackupDeps> = {}) {
  const logs: string[] = [];
  const value: BackupDeps = {
    env,
    now: () => new Date(at),
    archive: tarArchive,
    upload: async () => {
      throw new Error("no upload expected");
    },
    tempRoot: tempDir(),
    uploadTimeoutMs: 60_000,
    log: (line) => logs.push(line),
    ...overrides,
  };
  return { deps: value, logs };
}

test("an off-site copy decrypts with the owner's key into the database, secret.key and covers", async () => {
  const data = dataDir();
  const key = await identity();
  const bucket = fakeBucket();
  const { deps: run } = deps(
    { VERBATIM_DATA_DIR: data, ...offsiteEnv(key.recipient) },
    "2026-10-02T04:00:12Z",
    { upload: bucket.upload },
  );

  const result = await runBackup(run);

  expect(result.ok).toBe(true);
  const object = "verbatim/2026-10/verbatim-20261002-040012.tar.gz.age";
  expect(result.status.offsite).toEqual({
    configured: true,
    lastAttemptAt: "2026-10-02T04:00:12.000Z",
    lastSuccessAt: "2026-10-02T04:00:12.000Z",
    lastError: null,
    object,
    bytes: statSync(join(bucket.root, object)).size,
  });
  expect(readdirSync(join(data, "backups"))).toContain("verbatim-20261002-040012.db");
  // Nothing unencrypted is left behind.
  expect(readdirSync(run.tempRoot)).toEqual([]);

  const decrypter = new Decrypter();
  decrypter.addIdentity(key.secret);
  const plain = await decrypter.decrypt(new Uint8Array(readFileSync(join(bucket.root, object))));
  const out = tempDir();
  writeFileSync(join(out, "backup.tar.gz"), plain);
  expect(Bun.spawnSync(["tar", "-xzf", join(out, "backup.tar.gz"), "-C", out]).exitCode).toBe(0);
  const restored = new Database(join(out, "verbatim.db"), { readonly: true });
  expect(restored.query("SELECT title FROM videos").all()).toEqual([{ title: "北大学霸访谈" }]);
  restored.close();
  expect(readFileSync(join(out, "secret.key"), "utf8")).toBe(SECRET_KEY_FILE);
  expect(readFileSync(join(out, "covers", "v1.jpg"), "utf8")).toBe("jpeg bytes");

  // The admin page reads what the backup wrote.
  const later = Date.parse("2026-10-02T10:00:00Z");
  expect(await offsiteBackup(join(data, "backups", "status.json"), later)).toMatchObject({
    health: "ok",
    bytes: result.status.offsite.bytes,
  });
});

test("a failed upload keeps the last good copy on record, says why without secrets, and fails the run", async () => {
  const data = dataDir();
  const key = await identity();
  const env = { VERBATIM_DATA_DIR: data, ...offsiteEnv(key.recipient) };
  const bucket = fakeBucket();
  const first = await runBackup(deps(env, "2026-10-01T04:00:00Z", { upload: bucket.upload }).deps);
  expect(first.ok).toBe(true);

  const refused = Object.assign(
    new Error(`The OSS Access Key Id you provided does not exist: ${KEY_ID} ${SECRET}`),
    { name: "S3Error", code: "InvalidAccessKeyId" },
  );
  const failing = deps(env, "2026-10-02T04:00:00Z", {
    upload: async () => {
      throw refused;
    },
  });
  const second = await runBackup(failing.deps);

  expect(second.ok).toBe(false);
  expect(second.status.offsite).toMatchObject({
    configured: true,
    lastAttemptAt: "2026-10-02T04:00:00.000Z",
    lastSuccessAt: "2026-10-01T04:00:00.000Z",
    object: first.status.offsite.object,
    bytes: first.status.offsite.bytes,
  });
  const reason = second.status.offsite.lastError ?? "";
  expect(reason).toContain("AccessKey");
  const written = readFileSync(join(data, "backups", "status.json"), "utf8");
  for (const secret of [KEY_ID, SECRET, "aliyuncs.com"]) expect(written).not.toContain(secret);
  for (const secret of [KEY_ID, SECRET]) expect(failing.logs.join("\n")).not.toContain(secret);
  expect(readdirSync(failing.deps.tempRoot)).toEqual([]);
  const health = await offsiteBackup(join(data, "backups", "status.json"), Date.now());
  expect(health).toMatchObject({ health: "failing", error: reason });

  // A bucket that stored something else than was sent is a failure too.
  const short = await runBackup(
    deps(env, "2026-10-03T04:00:00Z", {
      upload: async (file, key, config) => (await bucket.upload(file, key, config)) - 1,
    }).deps,
  );
  expect(short.ok).toBe(false);
  expect(short.status.offsite.lastError).toContain("大小不一致");
});

test("an upload that hangs is given up on", async () => {
  const data = dataDir();
  const key = await identity();
  const { deps: run } = deps(
    { VERBATIM_DATA_DIR: data, ...offsiteEnv(key.recipient) },
    "2026-10-02T04:00:00Z",
    { upload: () => new Promise<number>(() => {}), uploadTimeoutMs: 50 },
  );
  const result = await runBackup(run);
  expect(result.ok).toBe(false);
  expect(result.status.offsite.lastError).toContain("没有完成");
  expect(readdirSync(run.tempRoot)).toEqual([]);
});

test("off-site settings are all or none, and a bad set fails the run but keeps the local copy", async () => {
  const key = await identity();
  const full = offsiteEnv(key.recipient);
  expect(offsiteConfig({})).toBeNull();
  expect(offsiteConfig(full)).toMatchObject({
    bucket: "verbatim-backup",
    region: "ap-southeast-1",
  });

  const { VERBATIM_BACKUP_S3_SECRET_ACCESS_KEY: _, ...partial } = full;
  expect(() => offsiteConfig(partial)).toThrow("VERBATIM_BACKUP_S3_SECRET_ACCESS_KEY");
  for (const recipient of ["age1notakey", "AGE-SECRET-KEY-1ABC", `${key.recipient}x`]) {
    expect(() => offsiteConfig({ ...full, VERBATIM_BACKUP_AGE_RECIPIENT: recipient })).toThrow(
      "age",
    );
  }

  const data = dataDir();
  const { deps: run } = deps({ VERBATIM_DATA_DIR: data, ...partial }, "2026-10-02T04:00:00Z");
  const result = await runBackup(run);
  expect(result.ok).toBe(false);
  expect(result.status.offsite.lastError).toContain("不完整");
  expect(result.status.offsite.lastError).not.toContain(KEY_ID);
  expect(readdirSync(join(data, "backups"))).toContain("verbatim-20261002-040000.db");
});

test("without off-site settings the run keeps the newest 14 local copies and succeeds", async () => {
  const data = dataDir();
  mkdirSync(join(data, "backups"));
  for (let day = 1; day <= 15; day++) {
    writeFileSync(
      join(data, "backups", `verbatim-202609${String(day).padStart(2, "0")}-040000.db`),
      "",
    );
  }
  writeFileSync(join(data, "backups", "keep-me.db"), "");
  const { deps: run } = deps({ VERBATIM_DATA_DIR: data }, "2026-10-02T04:00:00Z");

  const result = await runBackup(run);

  expect(result.ok).toBe(true);
  expect(result.status.offsite.configured).toBe(false);
  const names = readdirSync(join(data, "backups")).filter((n) => n.startsWith("verbatim-"));
  expect(names.length).toBe(14);
  expect(names).toContain("verbatim-20261002-040000.db");
  expect(names).not.toContain("verbatim-20260902-040000.db");
  expect(readdirSync(join(data, "backups"))).toContain("keep-me.db");
});

test("failure reasons come from fixed wording, never from the error's own text", () => {
  const s3 = (code: string) =>
    Object.assign(new Error(`https://${KEY_ID}:${SECRET}@bucket.example`), { code });
  expect(describeFailure(s3("NoSuchBucket"))).toContain("存储桶不存在");
  expect(describeFailure(s3("AccessDenied"))).toContain("oss:PutObject");
  expect(describeFailure(s3("DNSResolveFailed"))).toContain("连不上");
  expect(describeFailure(s3("SlowDown"))).toContain("SlowDown");
  for (const error of [s3("NoSuchBucket"), s3(`Bad ${SECRET}`), new Error(SECRET), SECRET, null]) {
    expect(describeFailure(error)).not.toContain(SECRET);
    expect(describeFailure(error)).not.toContain(KEY_ID);
  }
});

test("the bucket goes into the host: OSS refuses path-style requests", () => {
  expect(bucketEndpoint(ENDPOINT, "verbatim-backup")).toBe(
    "https://verbatim-backup.s3.oss-ap-southeast-1.aliyuncs.com",
  );
});
