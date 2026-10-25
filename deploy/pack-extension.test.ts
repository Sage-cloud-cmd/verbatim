import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changedFiles,
  contentsOf,
  liveVersion,
  type Packed,
  packVerdict,
  parsePacked,
  RECORD,
  recordVerdict,
} from "./pack-extension";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-pack-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const hash = (c: string) => c.repeat(64);
const built = { "background.js": hash("a"), "content-scripts/platform.js": hash("b") };
const packed = (version: string, files = built): Packed => ({ version, files });

test("a build that holds what its version was recorded with is packed", () => {
  expect(packVerdict(packed("0.6.0"), "0.6.0", { ...built })).toEqual({ ok: true });
});

test("new contents under a version already recorded stop the packing, naming what changed", () => {
  const changed = { ...built, "content-scripts/platform.js": hash("c") };
  const verdict = packVerdict(packed("0.6.0"), "0.6.0", changed);
  expect(verdict.ok).toBe(false);
  const message = verdict.ok ? "" : verdict.message;
  expect(message).toContain("content-scripts/platform.js");
  expect(message).toContain("版本号却还是 0.6.0");
  expect(message).toContain("--record");
  // A file added or gone is a change too.
  expect(packVerdict(packed("0.6.0"), "0.6.0", { ...built, "x.js": hash("d") }).ok).toBe(false);
  const { "background.js": _, ...fewer } = built;
  expect(packVerdict(packed("0.6.0"), "0.6.0", fewer).ok).toBe(false);
});

test("a version raised without recording what it holds stops too, and says how to record it", () => {
  for (const record of [packed("0.5.0"), null]) {
    const verdict = packVerdict(record, "0.6.0", built);
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? "" : verdict.message).toContain("bun deploy/pack-extension.ts --record");
  }
});

test("a version already live with other contents must be raised: recording it again is not offered", () => {
  const changed = { ...built, "content-scripts/platform.js": hash("c") };
  const live = packVerdict(packed("0.6.0"), "0.6.0", changed, "0.6.0");
  expect(live.ok).toBe(false);
  const said = live.ok ? "" : live.message;
  expect(said).toContain("已经在线上了");
  expect(said).toContain("升一级");
  expect(said).not.toContain("还没发布过");
  // Live is an older version, or the site could not be asked: both ways out are offered.
  for (const other of ["0.5.0", null]) {
    const verdict = packVerdict(packed("0.6.0"), "0.6.0", changed, other);
    expect(verdict.ok ? "" : verdict.message).toContain("还没发布过");
  }
  // Nothing changed: the version may go out again as it is.
  expect(packVerdict(packed("0.6.0"), "0.6.0", { ...built }, "0.6.0")).toEqual({ ok: true });
  // And the record of a live version is not replaced either.
  expect(recordVerdict(packed("0.6.0"), "0.6.0", changed, "0.6.0").ok).toBe(false);
  expect(recordVerdict(packed("0.6.0"), "0.6.0", changed, "0.5.0").ok).toBe(true);
  expect(recordVerdict(packed("0.5.0"), "0.6.0", changed, "0.5.0").ok).toBe(true);
});

test("the live version is read from the site's extension.json, and left out when it cannot be", async () => {
  const release = {
    version: "0.6.0",
    file: "/downloads/verbatim-extension-0.6.0.zip",
    size: 195_458,
    sha256: hash("e"),
    releasedAt: "2026-10-25T15:33:01.654Z",
  };
  const asked: string[] = [];
  const answering = (response: () => Response) => async (url: string) => {
    asked.push(url);
    return response();
  };
  expect(
    await liveVersion(
      "https://v.example",
      answering(() => Response.json(release)),
    ),
  ).toBe("0.6.0");
  expect(asked).toEqual(["https://v.example/downloads/extension.json"]);
  // The site's own page where no release is, something else, a refusal: nothing is known.
  const html = () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
  expect(await liveVersion("https://v.example", answering(html))).toBeNull();
  const other = () => Response.json({ version: "latest" });
  expect(await liveVersion("https://v.example", answering(other))).toBeNull();
  const refused = () => Response.json(release, { status: 502 });
  expect(await liveVersion("https://v.example", answering(refused))).toBeNull();
  const offline = async () => {
    throw new TypeError("fetch failed");
  };
  expect(await liveVersion("https://v.example", offline)).toBeNull();
  // A site that never answers is given up on after the deadline.
  const silent = (_: string, init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  expect(await liveVersion("https://v.example", silent, 20)).toBeNull();
});

test("the record only ever moves to a later version", () => {
  expect(recordVerdict(packed("0.6.0"), "0.5.9").ok).toBe(false);
  expect(recordVerdict(packed("0.6.0"), "0.6.0").ok).toBe(true);
  expect(recordVerdict(packed("0.6.0"), "0.6.1").ok).toBe(true);
  expect(recordVerdict(null, "0.1.0").ok).toBe(true);
});

test("a build's contents are its files by path, whatever order the disk lists them in", () => {
  mkdirSync(join(dir, "content-scripts"));
  writeFileSync(join(dir, "manifest.json"), "{}");
  writeFileSync(join(dir, "content-scripts", "platform.js"), "one");
  const first = contentsOf(dir);
  expect(Object.keys(first)).toEqual(["content-scripts/platform.js", "manifest.json"]);
  writeFileSync(join(dir, "content-scripts", "platform.js"), "two");
  expect(changedFiles(first, contentsOf(dir))).toEqual(["content-scripts/platform.js"]);
});

test("a record that is not one counts as none", () => {
  for (const text of [
    null,
    "",
    "{",
    "[]",
    '{"version":"0.6.0"}',
    '{"version":"0.6.0","files":{"a":"x"}}',
  ]) {
    expect(parsePacked(text)).toBeNull();
  }
  expect(parsePacked(JSON.stringify(packed("0.6.0")))).toEqual(packed("0.6.0"));
});

test("what is recorded is the version being built: a raised version is recorded before it ships", () => {
  const root = join(import.meta.dir, "..");
  const version = JSON.parse(
    readFileSync(join(root, "apps/extension/package.json"), "utf8"),
  ).version;
  const record = parsePacked(readFileSync(join(root, RECORD), "utf8"));
  expect(record?.version).toBe(version);
});
