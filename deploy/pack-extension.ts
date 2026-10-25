// Builds the browser extension and puts the download next to the web build, so the site itself
// serves it: apps/web/dist/downloads/verbatim-extension-<version>.zip plus extension.json (the
// contract's ExtensionRelease), which the install page and the extension's update check read.
//
// A version's contents must not change once it is out. Friends' extensions are told to update only
// when the version goes up, so new contents under an old version reach nobody, and the site's zip
// for that version changes under the same name. apps/extension/packed.json records what the
// current version holds (each built file's SHA-256); packing stops when the build no longer
// matches it, and says what to do.
//
// Usage: bun deploy/pack-extension.ts            build, compare with the record, pack (ship.sh)
//        bun deploy/pack-extension.ts --record   build and record what this version holds
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
// deploy is not a workspace: reach the contract and core by path.
import { EXTENSION_RELEASE_PATH, ExtensionRelease } from "../packages/contract/src/account";
import { isNewerVersion } from "../packages/core/src/domain/versions";

/** Every file of a build by its path in it, as the SHA-256 of its bytes. */
export type Contents = Record<string, string>;
/** What `apps/extension/packed.json` holds: a version and what it was built of. */
export type Packed = { version: string; files: Contents };
export type Verdict = { ok: true } | { ok: false; message: string };

export const RECORD = "apps/extension/packed.json";
const RECORD_COMMAND = "bun deploy/pack-extension.ts --record";

/** The files under `dir`, `/`-separated and sorted by path, each with its SHA-256. */
export function contentsOf(dir: string): Contents {
  const files: Contents = {};
  const walk = (at: string, prefix: string) => {
    const entries = readdirSync(at, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const full = join(at, entry.name);
      if (entry.isDirectory()) walk(full, path);
      else if (entry.isFile()) {
        files[path] = createHash("sha256").update(readFileSync(full)).digest("hex");
      }
    }
  };
  walk(dir, "");
  return files;
}

/** The record as stored, or null when there is none or it is not one. */
export function parsePacked(text: string | null): Packed | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as { version?: unknown; files?: unknown };
    const files = value.files;
    if (typeof value.version !== "string" || !files || typeof files !== "object") return null;
    const entries = Object.entries(files);
    if (!entries.every(([, hash]) => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash))) {
      return null;
    }
    return { version: value.version, files: Object.fromEntries(entries) as Contents };
  } catch {
    return null;
  }
}

/** The paths whose contents differ between two builds: changed, added or gone. */
export function changedFiles(before: Contents, after: Contents): string[] {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...paths].filter((path) => before[path] !== after[path]).sort();
}

/** Whether a build of `version` holding `files` may be packed, given the record; if not, why. */
export function packVerdict(record: Packed | null, version: string, files: Contents): Verdict {
  if (record === null || record.version !== version) {
    const recorded = record ? record.version : "（没有记录）";
    return {
      ok: false,
      message: `扩展的版本是 ${version}，${RECORD} 记的却是 ${recorded}：升了版本号以后要记下这一版装的是什么。运行 ${RECORD_COMMAND}，提交 ${RECORD}，再发布。`,
    };
  }
  const changed = changedFiles(record.files, files);
  if (changed.length === 0) return { ok: true };
  const named =
    changed.slice(0, 5).join("、") + (changed.length > 5 ? ` 等 ${changed.length} 个` : "");
  return {
    ok: false,
    message: [
      `扩展的内容变了（${named}），版本号却还是 ${version}。朋友的扩展只在版本号变大时才提醒更新，这样发出去他们收不到这些改动，网站上 ${version} 的安装包也会悄悄换掉。`,
      `- ${version} 已经发布过（线上 ${EXTENSION_RELEASE_PATH} 写的是 ${version}）：把 apps/extension/package.json 的 version 升一级，运行 ${RECORD_COMMAND}，提交后再发布。`,
      `- ${version} 还没发布过：运行 ${RECORD_COMMAND} 重新记下，提交后再发布。`,
    ].join("\n"),
  };
}

/** Whether the record may say `version` from now on: never a version older than the one it has. */
export function recordVerdict(record: Packed | null, version: string): Verdict {
  if (record && record.version !== version && !isNewerVersion(version, record.version)) {
    return {
      ok: false,
      message: `扩展的版本 ${version} 比 ${RECORD} 记的 ${record.version} 还旧：版本号只能往上升。`,
    };
  }
  return { ok: true };
}

function run(cmd: string[], cwd: string): void {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed (${result.exitCode})`);
}

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const root = resolve(import.meta.dir, "..");
  const extension = `${root}/apps/extension`;
  const built = `${extension}/.output/chrome-mv3`;
  const downloads = `${root}/apps/web/dist/downloads`;
  const recordFile = `${root}/${RECORD}`;

  run(["bunx", "wxt", "build"], extension);

  const pkg = await Bun.file(`${extension}/package.json`).json();
  const manifest = await Bun.file(`${built}/manifest.json`).json();
  if (manifest.version !== pkg.version) {
    throw new Error(`manifest ${manifest.version} ≠ package.json ${pkg.version}`);
  }
  const version: string = manifest.version;
  const files = contentsOf(built);
  const record = parsePacked(existsSync(recordFile) ? readFileSync(recordFile, "utf8") : null);

  if (process.argv.includes("--record")) {
    const allowed = recordVerdict(record, version);
    if (!allowed.ok) stop(allowed.message);
    const replaced = record?.version === version && changedFiles(record.files, files).length > 0;
    writeFileSync(recordFile, `${JSON.stringify({ version, files }, null, 2)}\n`);
    console.log(
      replaced
        ? `重新记下了扩展 ${version} 的内容，覆盖了原来的记录（只在 ${version} 还没发布过时这样做）。提交 ${RECORD}。`
        : `记下了扩展 ${version} 的内容（${Object.keys(files).length} 个文件）。提交 ${RECORD}。`,
    );
    return;
  }

  const verdict = packVerdict(record, version, files);
  if (!verdict.ok) stop(verdict.message);

  // Files at the zip's root: unzipping makes one folder that has manifest.json directly inside,
  // which is the folder Chrome's "load unpacked" wants.
  const file = `/downloads/verbatim-extension-${version}.zip`;
  rmSync(downloads, { recursive: true, force: true });
  mkdirSync(downloads, { recursive: true });
  run(["zip", "-r", "-X", "-q", `${root}/apps/web/dist${file}`, "."], built);

  const zip = new Uint8Array(await Bun.file(`${root}/apps/web/dist${file}`).arrayBuffer());
  const release = ExtensionRelease.parse({
    version,
    file,
    size: zip.byteLength,
    sha256: createHash("sha256").update(zip).digest("hex"),
    releasedAt: new Date().toISOString(),
  });
  await Bun.write(`${root}/apps/web/dist${EXTENSION_RELEASE_PATH}`, `${JSON.stringify(release)}\n`);
  console.log(`扩展 ${release.version}：${file}（${Math.round(release.size / 1024)} KB）`);
}

if (import.meta.main) await main();
