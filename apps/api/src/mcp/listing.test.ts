import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mcpServer, mcpTools } from "@verbatim/contract";
import { z } from "zod";
import { toolListing, toolListingHash } from "./listing";

// Whether DeepTutor is restarted after a release: exactly when what Verbatim tells a client on
// connecting changes. The listing has to see every part of that; deploy/remote.sh has to compare
// the listings of the old and the new release, and fall back to the old rule when it cannot.

describe("the listing a release is compared by", () => {
  test("is the instructions and every tool as a client receives them, the same every time", async () => {
    const listing = JSON.parse(await toolListing()) as {
      instructions: string;
      tools: { name: string; description: string; inputSchema: object }[];
    };
    expect(listing.instructions).toBe(mcpServer.instructions);
    expect(listing.tools.map((tool) => tool.name)).toEqual(Object.keys(mcpTools));
    expect(listing.tools[0]?.description).toBe(mcpTools.transcribe_video.description);
    expect(await toolListingHash()).toMatch(/^[0-9a-f]{64}$/);
    expect(await toolListingHash()).toBe(await toolListingHash());
  });

  test("changes with a description, with what a tool takes, and with the instructions", async () => {
    const before = await toolListingHash();
    const tool = mcpTools.list_videos as { description: string; input: unknown };
    const server = mcpServer as { instructions: string };
    const kept = { description: tool.description, input: tool.input, says: server.instructions };
    try {
      tool.description = `${kept.description} One more rule.`;
      expect(await toolListingHash()).not.toBe(before);
      tool.description = kept.description;
      tool.input = z.object({ limit: z.number().int().min(1).max(50).default(20) });
      expect(await toolListingHash()).not.toBe(before);
      tool.input = kept.input;
      server.instructions = `${kept.says}多一句。`;
      expect(await toolListingHash()).not.toBe(before);
    } finally {
      tool.description = kept.description;
      tool.input = kept.input;
      server.instructions = kept.says;
    }
    expect(await toolListingHash()).toBe(before);
  });
});

describe("deploy/remote.sh decides on a restart from the listings", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "verbatim-listing-"));
    // macOS has no `timeout`; the server's runs the command it is given, as this does.
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin/timeout"), '#!/usr/bin/env bash\nshift\nexec "$@"\n');
    chmodSync(join(root, "bin/timeout"), 0o755);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A release: its tools file, and a listing script that prints `hash` (or fails, for null). */
  function release(name: string, tools: string, hash?: string | null) {
    const dir = join(root, name);
    mkdirSync(join(dir, "packages/contract/src"), { recursive: true });
    writeFileSync(join(dir, "packages/contract/src/mcp.ts"), tools);
    if (hash !== undefined) {
      mkdirSync(join(dir, "apps/api/src/mcp"), { recursive: true });
      writeFileSync(
        join(dir, "apps/api/src/mcp/listing.ts"),
        hash === null ? "process.exit(3);\n" : `console.log(${JSON.stringify(hash)});\n`,
      );
    }
    return dir;
  }

  /** The block of remote.sh that decides, run on its own, with this machine's bun. */
  function decides(previous: string, next: string): boolean {
    const script = readFileSync(join(import.meta.dir, "../../../../deploy/remote.sh"), "utf8");
    const block = /# >>> tools-changed[^\n]*\n([\s\S]*?)# <<< tools-changed/.exec(script)?.[1];
    if (!block) throw new Error("remote.sh has no tools-changed block");
    const run = Bun.spawnSync(
      [
        "bash",
        "-c",
        `set -euo pipefail\nprevious="$1"\nRELEASE="$2"\n${block.replaceAll("/usr/local/bin/bun", process.execPath)}\necho "changed=\${tools_changed}"`,
        "remote.sh",
        previous,
        next,
      ],
      { env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` } },
    );
    const said = run.stdout.toString().trim();
    if (run.exitCode !== 0) throw new Error(`the block failed: ${run.stderr.toString()}`);
    return said === "changed=1";
  }

  const A = "a".repeat(64);
  const B = "b".repeat(64);

  test("the same listing: no restart, whatever else changed in the tools file", () => {
    expect(decides(release("old", "v1", A), release("new", "v2", A))).toBe(false);
  });

  test("another listing: a restart, even with the tools file as it was", () => {
    expect(decides(release("old", "same", A), release("new", "same", B))).toBe(true);
  });

  test("an old release without the listing script is compared by the tools file, as before", () => {
    expect(decides(release("old", "v1"), release("new", "v2", A))).toBe(true);
    expect(decides(release("old1", "same"), release("new1", "same", A))).toBe(false);
  });

  test("a listing that cannot be had falls back to the tools file too", () => {
    expect(decides(release("old", "v1", null), release("new", "v2", A))).toBe(true);
    expect(decides(release("old1", "same", A), release("new1", "same", null))).toBe(false);
    expect(decides(release("old2", "same", "not a hash"), release("new2", "same", A))).toBe(false);
  });

  test("the first release, or the same one installed again, restarts nothing", () => {
    const only = release("only", "v1", A);
    expect(decides("", only)).toBe(false);
    expect(decides(only, only)).toBe(false);
  });
});
