import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "verbatim-assets-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A release directory; with `assets`, one holding a web build with those files. */
function release(name: string, assets?: Record<string, string>): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  if (assets) {
    mkdirSync(join(dir, "apps/web/dist/assets"), { recursive: true });
    for (const [file, content] of Object.entries(assets)) {
      writeFileSync(join(dir, "apps/web/dist/assets", file), content);
    }
  }
  return dir;
}

function carry(previous: string, next: string): number {
  const script = join(import.meta.dir, "carry-assets.sh");
  return Bun.spawnSync(["bash", script, previous, next], { stdout: "ignore", stderr: "ignore" })
    .exitCode;
}

/** The build files a release serves, by name. */
function served(dir: string): Record<string, string> {
  const assets = join(dir, "apps/web/dist/assets");
  return Object.fromEntries(
    readdirSync(assets)
      .sort()
      .map((file) => [file, readFileSync(join(assets, file), "utf8")]),
  );
}

const A = { "index-AAA.js": "index of a", "detail-AAA.js": "detail of a", "icons-SSS.js": "as a" };
const B = { "index-BBB.js": "index of b", "icons-SSS.js": "as b" };

test("a release also serves the build before it, and its own files are never replaced", () => {
  const a = release("a", A);
  const b = release("b", B);
  const both = { ...A, ...B };
  expect({ code: carry(a, b), b: served(b), a: served(a) }).toEqual({ code: 0, b: both, a: A });
  // Run again (a release installed twice): nothing changes.
  expect({ code: carry(a, b), b: served(b) }).toEqual({ code: 0, b: both });
});

test("only one release back is carried, however often each release was installed", () => {
  const a = release("a", A);
  const b = release("b", B);
  const c = release("c", { "index-CCC.js": "index of c" });
  carry(a, b);
  carry(a, b);
  carry(b, c);
  expect(served(c)).toEqual({ ...B, "index-CCC.js": "index of c" });
});

test("a first install and a release without a web build go through untouched", () => {
  const b = release("b", B);
  expect({ code: carry(join(root, "never-installed"), b), b: served(b) }).toEqual({
    code: 0,
    b: B,
  });
  const bare = release("bare");
  expect({ code: carry(b, bare), files: readdirSync(bare) }).toEqual({ code: 0, files: [] });
});

test("the scripts that run on the server parse", () => {
  for (const script of ["remote.sh", "carry-assets.sh"]) {
    const checked = Bun.spawnSync(["bash", "-n", join(import.meta.dir, script)]);
    expect({ script, code: checked.exitCode }).toEqual({ script, code: 0 });
  }
});
