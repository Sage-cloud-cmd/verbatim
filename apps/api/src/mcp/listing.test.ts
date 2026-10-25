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

describe("deploy/remote.sh restarts DeepTutor exactly when its tools are not this release's", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "verbatim-listing-"));
    mkdirSync(join(root, "bin"));
    // macOS has no `timeout`; the server's runs the command it is given, as this does.
    writeFileSync(join(root, "bin/timeout"), '#!/usr/bin/env bash\nshift\nexec "$@"\n');
    // DeepTutor's container: `ps` names it, `restart` is written down (and fails on request).
    writeFileSync(
      join(root, "bin/docker"),
      `#!/usr/bin/env bash\nif [[ "$1" == ps ]]; then echo deeptutor; exit 0; fi\necho "$*" >> "${join(root, "docker.log")}"\n[[ ! -f "${join(root, "docker.fails")}" ]]\n`,
    );
    for (const tool of ["timeout", "docker"]) chmodSync(join(root, "bin", tool), 0o755);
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

  const seen = () => join(root, "deeptutor-tools.sha256");

  /**
   * The block of remote.sh that decides and restarts, run on its own with this machine's bun and
   * the stubs: whether DeepTutor was restarted, and what is then on record as given to it.
   */
  function install(previous: string, next: string, env: Record<string, string> = {}) {
    const script = readFileSync(join(import.meta.dir, "../../../../deploy/remote.sh"), "utf8");
    const block = /# >>> deeptutor-tools[^\n]*\n([\s\S]*?)# <<< deeptutor-tools/.exec(script)?.[1];
    if (!block) throw new Error("remote.sh has no deeptutor-tools block");
    const body = block
      .replaceAll("/usr/local/bin/bun", process.execPath)
      .replaceAll("/var/lib/verbatim/deeptutor-tools.sha256", seen());
    rmSync(join(root, "docker.log"), { force: true });
    const run = Bun.spawnSync(
      [
        "bash",
        "-c",
        `set -euo pipefail\nprevious="$1"\nRELEASE="$2"\n${body}`,
        "remote.sh",
        previous,
        next,
      ],
      { env: { ...process.env, ...env, PATH: `${join(root, "bin")}:${process.env.PATH}` } },
    );
    if (run.exitCode !== 0) throw new Error(`the block failed: ${run.stderr.toString()}`);
    let log = "";
    try {
      log = readFileSync(join(root, "docker.log"), "utf8");
    } catch {}
    let given: string | null = null;
    try {
      given = readFileSync(seen(), "utf8").trim();
    } catch {}
    return { restarted: log.includes("restart deeptutor"), given };
  }

  const A = "a".repeat(64);
  const B = "b".repeat(64);
  const remember = (hash: string) => writeFileSync(seen(), `${hash}\n`);

  test("what DeepTutor was given decides, whatever the release before published", () => {
    remember(A);
    expect(install(release("old", "v1", B), release("new", "v2", A))).toEqual({
      restarted: false,
      given: A,
    });
    remember(A);
    expect(install(release("old1", "same", A), release("new1", "same", B))).toEqual({
      restarted: true,
      given: B,
    });
  });

  test("the same release shipped again after an install that stopped short still restarts it", () => {
    const again = release("again", "v2", B);
    remember(A);
    expect(install(again, again)).toEqual({ restarted: true, given: B });
    // Once it has them, shipping it once more restarts nothing.
    expect(install(again, again)).toEqual({ restarted: false, given: B });
    // With nothing on record, an install of the same release cannot know, and restarts.
    rmSync(seen());
    expect(install(again, again)).toEqual({ restarted: true, given: B });
  });

  test("with nothing on record: the previous release's listing, else its tools file, as before", () => {
    expect(install(release("old", "same", A), release("new", "same", A))).toEqual({
      restarted: false,
      given: A,
    });
    rmSync(seen());
    expect(install(release("old1", "same", A), release("new1", "same", B))).toEqual({
      restarted: true,
      given: B,
    });
    rmSync(seen());
    expect(install(release("old2", "v1"), release("new2", "v2", A)).restarted).toBe(true);
    rmSync(seen());
    expect(install(release("old3", "same"), release("new3", "same", A)).restarted).toBe(false);
  });

  test("a listing that cannot be had falls back to the tools file, and records nothing", () => {
    remember(A);
    expect(install(release("old", "v1", A), release("new", "v2", null))).toEqual({
      restarted: true,
      given: A,
    });
    expect(install(release("old1", "same", A), release("new1", "same", "not a hash"))).toEqual({
      restarted: false,
      given: A,
    });
  });

  test("a restart that fails, or is skipped, leaves the old record so the next install tries again", () => {
    remember(A);
    writeFileSync(join(root, "docker.fails"), "");
    expect(install(release("old", "v1", A), release("new", "v2", B))).toEqual({
      restarted: true,
      given: A,
    });
    rmSync(join(root, "docker.fails"));
    expect(
      install(release("old1", "v1", A), release("new1", "v2", B), { VERBATIM_KEEP_DEEPTUTOR: "1" }),
    ).toEqual({ restarted: false, given: A });
    expect(install(release("old2", "v1", A), release("new2", "v2", B))).toEqual({
      restarted: true,
      given: B,
    });
  });

  test("the very first install restarts nothing and records what DeepTutor will connect to", () => {
    expect(install("", release("only", "v1", A))).toEqual({ restarted: false, given: A });
  });
});
