// The daily backup (`deploy/backup.ts`): a consistent copy of the database kept on this server,
// then, when set up, one encrypted archive of that copy, secret.key and the covers uploaded to an
// S3-compatible bucket (Aliyun OSS in Singapore). Only the owner's offline age key can open it;
// the upload key can write and read but not delete. Audio is not included: it is a cache that can
// be fetched or uploaded again, while text and keys cannot.
//
// Pure helpers plus `runBackup`, whose tar and upload steps are injectable for tests.
import { Database } from "bun:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { Encrypter } from "age-encryption";
import { S3Client } from "bun";

export const KEEP_LOCAL = 14;
export const UPLOAD_TIMEOUT_MS = 20 * 60_000;
const SNAPSHOT = /^verbatim-\d{8}-\d{6}\.db$/;
/** Archives up to this size go up in one PUT (read into memory); larger ones in parts this big. */
const PART_BYTES = 256 * 1024 * 1024;

type Env = Record<string, string | undefined>;

/** A failure whose message is already safe to show on the admin page. */
export class BackupError extends Error {
  override readonly name = "BackupError";
}

// ------------------------------------------------------------------ configuration

/** Where things are; resolved the same way as `runtimeConfig` in packages/db/src/env.ts. */
export function backupPaths(env: Env) {
  const dataDir = resolve(env.VERBATIM_DATA_DIR || "data");
  const backupsDir = join(dataDir, "backups");
  return {
    dataDir,
    dbPath: env.VERBATIM_DB_PATH ? resolve(env.VERBATIM_DB_PATH) : join(dataDir, "verbatim.db"),
    secretFile: env.VERBATIM_SECRET_FILE
      ? resolve(env.VERBATIM_SECRET_FILE)
      : join(dataDir, "secret.key"),
    coversDir: join(dataDir, "covers"),
    backupsDir,
    statusFile: join(backupsDir, "status.json"),
  };
}
export type BackupPaths = ReturnType<typeof backupPaths>;

export type OffsiteConfig = {
  recipient: string;
  /** The service endpoint without the bucket, e.g. `https://s3.oss-ap-southeast-1.aliyuncs.com`. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

const VARS = {
  recipient: "VERBATIM_BACKUP_AGE_RECIPIENT",
  endpoint: "VERBATIM_BACKUP_S3_ENDPOINT",
  region: "VERBATIM_BACKUP_S3_REGION",
  bucket: "VERBATIM_BACKUP_S3_BUCKET",
  accessKeyId: "VERBATIM_BACKUP_S3_ACCESS_KEY_ID",
  secretAccessKey: "VERBATIM_BACKUP_S3_SECRET_ACCESS_KEY",
} as const satisfies Record<keyof OffsiteConfig, string>;

/** An age public key (`age1…`) this version can encrypt to. */
export function isAgeRecipient(value: string): boolean {
  if (!/^age1[0-9a-z]+$/.test(value)) return false;
  try {
    new Encrypter().addRecipient(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * The off-site settings from `/etc/verbatim/backup.env`: all six or none. Null when none is set;
 * a partial or malformed set is a `BackupError` naming the variables, never their values.
 */
export function offsiteConfig(env: Env): OffsiteConfig | null {
  const values = Object.fromEntries(
    Object.entries(VARS).map(([field, name]) => [field, env[name]?.trim() ?? ""]),
  ) as OffsiteConfig;
  const missing = (Object.keys(VARS) as (keyof OffsiteConfig)[]).filter((f) => !values[f]);
  if (missing.length === Object.keys(VARS).length) return null;
  if (missing.length > 0) {
    throw new BackupError(`异地备份配置不完整，缺少 ${missing.map((f) => VARS[f]).join("、")}`);
  }
  if (!isAgeRecipient(values.recipient)) {
    throw new BackupError(`${VARS.recipient} 不是有效的 age 公钥（应以 age1 开头）`);
  }
  let url: URL;
  try {
    url = new URL(values.endpoint);
  } catch {
    throw new BackupError(`${VARS.endpoint} 不是有效的网址`);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/") {
    throw new BackupError(`${VARS.endpoint} 应是 https://主机名 的形式，不带路径和账号`);
  }
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(values.bucket)) {
    throw new BackupError(`${VARS.bucket} 不是有效的存储桶名（小写字母、数字和连字符）`);
  }
  if (!/^[a-z0-9-]+$/.test(values.region)) {
    throw new BackupError(`${VARS.region} 不是有效的地域，例如 ap-southeast-1`);
  }
  return { ...values, endpoint: url.origin };
}

/**
 * Aliyun OSS only accepts virtual-hosted requests, and Bun's S3Client sends them to the endpoint
 * as given, so the bucket goes into the host here: `https://<bucket>.s3.oss-…aliyuncs.com`.
 * R2, B2 and AWS accept the same form.
 */
export function bucketEndpoint(endpoint: string, bucket: string): string {
  const url = new URL(endpoint);
  return `${url.protocol}//${bucket}.${url.host}`;
}

// ------------------------------------------------------------------ names

/** `20261002-040012` in UTC, shared by the local copy and the off-site object of one run. */
export function stamp(at: Date): string {
  return at.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

/** `verbatim/2026-10/verbatim-20261002-040012.tar.gz.age`: one folder per month. */
export function objectKey(at: Date): string {
  return `verbatim/${at.toISOString().slice(0, 7)}/verbatim-${stamp(at)}.tar.gz.age`;
}

// ------------------------------------------------------------------ status file

export type OffsiteStatus = {
  configured: boolean;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  /** Why the latest attempt failed; null after a success. Shown on the admin page. */
  lastError: string | null;
  object: string | null;
  bytes: number | null;
};

export type BackupStatus = {
  local: { at: string; file: string } | null;
  offsite: OffsiteStatus;
};

export type OffsiteOutcome =
  | { kind: "off" }
  | { kind: "ok"; object: string; bytes: number }
  | { kind: "failed"; error: string };

const text = (v: unknown) => (typeof v === "string" ? v : null);
const count = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

/** The previous status, field by field; null when it is missing or unreadable. */
export function readStatus(file: string): BackupStatus | null {
  let value: { local?: Record<string, unknown> | null; offsite?: Record<string, unknown> };
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const o = value?.offsite;
  if (!o || typeof o !== "object") return null;
  const at = text(value.local?.at);
  const name = text(value.local?.file);
  return {
    local: at && name ? { at, file: name } : null,
    offsite: {
      configured: o.configured === true,
      lastAttemptAt: text(o.lastAttemptAt),
      lastSuccessAt: text(o.lastSuccessAt),
      lastError: text(o.lastError),
      object: text(o.object),
      bytes: count(o.bytes),
    },
  };
}

/** The off-site part after this run; a failure keeps the last success, its object and size. */
export function nextOffsite(
  previous: OffsiteStatus | null,
  at: Date,
  outcome: OffsiteOutcome,
): OffsiteStatus {
  const kept = {
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    object: previous?.object ?? null,
    bytes: previous?.bytes ?? null,
  };
  switch (outcome.kind) {
    case "off":
      return {
        configured: false,
        lastAttemptAt: previous?.lastAttemptAt ?? null,
        lastError: null,
        ...kept,
      };
    case "ok":
      return {
        configured: true,
        lastAttemptAt: at.toISOString(),
        lastSuccessAt: at.toISOString(),
        lastError: null,
        object: outcome.object,
        bytes: outcome.bytes,
      };
    case "failed":
      return {
        configured: true,
        lastAttemptAt: at.toISOString(),
        lastError: outcome.error,
        ...kept,
      };
  }
}

/** Replaces the status file in one step, so the API never reads half of it. */
export function writeStatus(file: string, status: BackupStatus): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o640 });
  renameSync(temp, file);
}

// ------------------------------------------------------------------ errors

const NETWORK = new Set([
  "DNSResolveFailed",
  "ConnectionRefused",
  "ConnectionClosed",
  "ConnectionReset",
  "FailedToOpenSocket",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ETIMEDOUT",
]);

/**
 * One short Chinese sentence for the admin page. Built only from fixed wording and the provider's
 * error code (an identifier like `AccessDenied`), never from messages, addresses or keys.
 */
export function describeFailure(error: unknown): string {
  if (error instanceof BackupError) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  const id = typeof code === "string" && /^[A-Za-z][A-Za-z0-9_]{1,63}$/.test(code) ? code : null;
  switch (id) {
    case "InvalidAccessKeyId":
    case "SignatureDoesNotMatch":
      return "对象存储不认这把 AccessKey：检查 AccessKey ID 和 Secret 是否填对、是否被禁用";
    case "AccessDenied":
    case "Forbidden":
      return "对象存储拒绝写入：检查子账号的授权策略是否允许 oss:PutObject 和 oss:GetObject";
    case "NoSuchBucket":
      return "存储桶不存在：检查存储桶名字和地域、endpoint 是否对应";
    case "RequestTimeTooSkewed":
      return "服务器时间和对象存储相差太多，请检查服务器的时间同步";
    case null:
      return "异地备份失败，原因见服务器日志：journalctl -u verbatim-backup";
  }
  if (NETWORK.has(id) || /CERT|TLS|SSL/i.test(id)) {
    return "连不上对象存储：检查服务器网络和 VERBATIM_BACKUP_S3_ENDPOINT";
  }
  return `对象存储返回错误（${id}），原因见服务器日志：journalctl -u verbatim-backup`;
}

/** For the journal: the error with any configured secret blanked out. */
function scrub(error: unknown, config: OffsiteConfig | null): string {
  let text =
    error instanceof Error
      ? `${error.name}${"code" in error ? ` ${String(error.code)}` : ""}: ${error.message}`
      : String(error);
  if (config) {
    for (const secret of [config.secretAccessKey, config.accessKeyId]) {
      if (secret) text = text.replaceAll(secret, "***");
    }
  }
  return text.slice(0, 500);
}

// ------------------------------------------------------------------ steps

/** `VACUUM INTO` gives a consistent copy while the API and worker keep writing. */
export function takeSnapshot(paths: BackupPaths, at: Date): string {
  mkdirSync(paths.backupsDir, { recursive: true });
  const target = join(paths.backupsDir, `verbatim-${stamp(at)}.db`);
  const db = new Database(paths.dbPath, { readonly: true });
  try {
    db.run(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  } finally {
    db.close();
  }
  return target;
}

/** Keeps the newest `keep` copies; returns how many were removed. */
export function pruneSnapshots(dir: string, keep = KEEP_LOCAL): number {
  const old = readdirSync(dir)
    .filter((name) => SNAPSHOT.test(name))
    .sort()
    .slice(0, -keep);
  for (const name of old) rmSync(join(dir, name));
  return old.length;
}

/** Copies a directory tree; files that vanish meanwhile (a video deleted) are skipped. */
function copyTree(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    try {
      if (entry.isDirectory()) copyTree(source, join(to, entry.name));
      else if (entry.isFile()) copyFileSync(source, join(to, entry.name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

/** Packs `entries` of `dir` into a gzipped tar with the system `tar`. */
export type Archive = (dir: string, entries: string[], out: string) => Promise<void>;
/** Uploads `file` as `key`; resolves to the size the bucket reports for it afterwards. */
export type Upload = (file: string, key: string, config: OffsiteConfig) => Promise<number>;

export const tarArchive: Archive = async (dir, entries, out) => {
  const tar = Bun.spawn(["tar", "-czf", out, "-C", dir, ...entries], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([tar.exited, new Response(tar.stderr).text()]);
  if (code !== 0) {
    console.error(`tar exited with ${code}: ${stderr.trim().slice(0, 500)}`);
    throw new BackupError("打包备份文件失败，原因见服务器日志：journalctl -u verbatim-backup");
  }
};

export const s3Upload: Upload = async (file, key, config) => {
  const client = new S3Client({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
    bucket: config.bucket,
    endpoint: bucketEndpoint(config.endpoint, config.bucket),
    virtualHostedStyle: true,
    partSize: PART_BYTES,
    queueSize: 1,
  });
  await client.write(key, Bun.file(file), { type: "application/octet-stream" });
  return (await client.file(key).stat()).size;
};

async function encryptFile(from: string, to: string, recipient: string): Promise<void> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  await Bun.write(to, new Response(await encrypter.encrypt(Bun.file(from).stream())));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: Timer | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new BackupError(`上传超过 ${Math.round(ms / 60_000)} 分钟没有完成，已放弃`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Archive → encrypt → upload → check the size the bucket reports. Plaintext lives only in a
 * private temp directory (under systemd, the unit's own /tmp) and is gone before the upload starts.
 */
async function sendOffsite(
  paths: BackupPaths,
  snapshot: string,
  config: OffsiteConfig,
  at: Date,
  deps: Pick<BackupDeps, "archive" | "upload" | "tempRoot" | "uploadTimeoutMs">,
): Promise<{ object: string; bytes: number }> {
  if (!existsSync(paths.secretFile)) {
    throw new BackupError("找不到 secret.key，这次没有上传（没有它，备份里的服务商 Key 解不开）");
  }
  const work = mkdtempSync(join(deps.tempRoot, "verbatim-offsite-"));
  try {
    const stage = join(work, "stage");
    mkdirSync(stage, { mode: 0o700 });
    copyFileSync(snapshot, join(stage, "verbatim.db"));
    copyFileSync(paths.secretFile, join(stage, "secret.key"));
    const entries = ["verbatim.db", "secret.key"];
    if (existsSync(paths.coversDir)) {
      copyTree(paths.coversDir, join(stage, "covers"));
      entries.push("covers");
    }
    const archive = join(work, "backup.tar.gz");
    await deps.archive(stage, entries, archive);
    const sealed = join(work, "backup.tar.gz.age");
    await encryptFile(archive, sealed, config.recipient);
    rmSync(stage, { recursive: true, force: true });
    rmSync(archive, { force: true });

    const bytes = statSync(sealed).size;
    const object = objectKey(at);
    const remote = await withTimeout(deps.upload(sealed, object, config), deps.uploadTimeoutMs);
    if (remote !== bytes) {
      throw new BackupError(`上传后核对大小不一致（本地 ${bytes} 字节，对象存储 ${remote} 字节）`);
    }
    return { object, bytes };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export type BackupDeps = {
  env: Env;
  now: () => Date;
  archive: Archive;
  upload: Upload;
  /** Where the private work directory goes. */
  tempRoot: string;
  uploadTimeoutMs: number;
  log: (line: string) => void;
};

export const realDeps = (env: Env = process.env): BackupDeps => ({
  env,
  now: () => new Date(),
  archive: tarArchive,
  upload: s3Upload,
  tempRoot: tmpdir(),
  uploadTimeoutMs: UPLOAD_TIMEOUT_MS,
  log: (line) => console.log(line),
});

/**
 * One run: the local copy (kept as before), then the off-site copy when configured, then the
 * status file. `ok` is false when any configured step failed, so systemd marks the run failed.
 */
export async function runBackup(deps: BackupDeps): Promise<{ ok: boolean; status: BackupStatus }> {
  const paths = backupPaths(deps.env);
  const at = deps.now();
  mkdirSync(paths.backupsDir, { recursive: true });
  const previous = readStatus(paths.statusFile);

  let local = previous?.local ?? null;
  let snapshot: string | null = null;
  try {
    snapshot = takeSnapshot(paths, at);
    local = { at: at.toISOString(), file: basename(snapshot) };
    const removed = pruneSnapshots(paths.backupsDir);
    deps.log(`backup ${snapshot}; removed ${removed} old`);
  } catch (error) {
    deps.log(`local backup failed: ${scrub(error, null)}`);
  }

  let outcome: OffsiteOutcome = { kind: "off" };
  let config: OffsiteConfig | null = null;
  try {
    config = offsiteConfig(deps.env);
    if (config) {
      if (!snapshot) throw new BackupError("数据库快照没有做成，这次没有上传");
      const sent = await sendOffsite(paths, snapshot, config, at, deps);
      outcome = { kind: "ok", ...sent };
      deps.log(`offsite ${sent.object}; ${sent.bytes} bytes`);
    }
  } catch (error) {
    outcome = { kind: "failed", error: describeFailure(error) };
    deps.log(`offsite backup failed: ${scrub(error, config)}`);
  }

  const status: BackupStatus = {
    local,
    offsite: nextOffsite(previous?.offsite ?? null, at, outcome),
  };
  writeStatus(paths.statusFile, status);
  return { ok: snapshot !== null && outcome.kind !== "failed", status };
}
