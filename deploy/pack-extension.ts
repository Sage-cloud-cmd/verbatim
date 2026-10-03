// Builds the browser extension and puts the download next to the web build, so the site itself
// serves it: apps/web/dist/downloads/verbatim-extension-<version>.zip plus extension.json (the
// contract's ExtensionRelease), which the install page and the extension's update check read.
// Usage: bun deploy/pack-extension.ts   (ship.sh runs it after `vite build`)
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
// deploy is not a workspace: reach the contract by path.
import { EXTENSION_RELEASE_PATH, ExtensionRelease } from "../packages/contract/src/account";

const root = resolve(import.meta.dir, "..");
const extension = `${root}/apps/extension`;
const built = `${extension}/.output/chrome-mv3`;
const downloads = `${root}/apps/web/dist/downloads`;

function run(cmd: string[], cwd: string): void {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed (${result.exitCode})`);
}

run(["bunx", "wxt", "build"], extension);

const pkg = await Bun.file(`${extension}/package.json`).json();
const manifest = await Bun.file(`${built}/manifest.json`).json();
if (manifest.version !== pkg.version) {
  throw new Error(`manifest ${manifest.version} ≠ package.json ${pkg.version}`);
}

// Files at the zip's root: unzipping makes one folder that has manifest.json directly inside,
// which is the folder Chrome's "load unpacked" wants.
const file = `/downloads/verbatim-extension-${manifest.version}.zip`;
rmSync(downloads, { recursive: true, force: true });
mkdirSync(downloads, { recursive: true });
run(["zip", "-r", "-X", "-q", `${root}/apps/web/dist${file}`, "."], built);

const zip = new Uint8Array(await Bun.file(`${root}/apps/web/dist${file}`).arrayBuffer());
const release = ExtensionRelease.parse({
  version: manifest.version,
  file,
  size: zip.byteLength,
  sha256: createHash("sha256").update(zip).digest("hex"),
  releasedAt: new Date().toISOString(),
});
await Bun.write(`${root}/apps/web/dist${EXTENSION_RELEASE_PATH}`, `${JSON.stringify(release)}\n`);
console.log(`扩展 ${release.version}：${file}（${Math.round(release.size / 1024)} KB）`);
