// Fails when a workspace imports a sibling it is not allowed to depend on,
// or reaches outside its own folder with a relative path. This is what keeps
// parallel lanes from editing into each other: the only shared surface is the contract.
import { Glob } from "bun";

const allowed: Record<string, string[]> = {
  "packages/contract": [],
  "packages/core": ["@verbatim/contract"],
  "packages/db": ["@verbatim/contract", "@verbatim/core"],
  "packages/platforms": ["@verbatim/contract", "@verbatim/core"],
  "apps/api": ["@verbatim/contract", "@verbatim/core", "@verbatim/db", "@verbatim/platforms"],
  "apps/worker": ["@verbatim/contract", "@verbatim/core", "@verbatim/db", "@verbatim/platforms"],
  "apps/web": ["@verbatim/contract", "@verbatim/core"],
  "apps/extension": ["@verbatim/contract", "@verbatim/core"],
};

// contract and core run in the browser too: no runtime modules, no third-party code beyond zod.
const pureExternals: Record<string, string[]> = {
  "packages/contract": ["zod"],
  "packages/core": [],
};

const importPattern =
  /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(?\s*['"]([^'"]+)['"]/g;
const root = `${import.meta.dir}/..`;
const problems: string[] = [];

for (const [workspace, deps] of Object.entries(allowed)) {
  for await (const file of new Glob(`${workspace}/src/**/*.{ts,tsx}`).scan(root)) {
    const source = await Bun.file(`${root}/${file}`).text();
    for (const match of source.matchAll(importPattern)) {
      const spec = match[1] ?? match[2] ?? "";
      if (spec.startsWith("@verbatim/")) {
        const name = spec.split("/").slice(0, 2).join("/");
        if (!deps.includes(name)) problems.push(`${file}: imports ${name}`);
      } else if (workspace in pureExternals && !spec.startsWith(".") && !file.includes(".test.")) {
        const name = spec.startsWith("@")
          ? spec.split("/").slice(0, 2).join("/")
          : spec.split("/")[0];
        if (!pureExternals[workspace]?.includes(name ?? ""))
          problems.push(`${file}: imports ${spec}`);
      } else if (spec.startsWith(".")) {
        const resolved = new URL(spec, `file:///${file}`).pathname.slice(1);
        if (!resolved.startsWith(`${workspace}/`))
          problems.push(`${file}: reaches outside via ${spec}`);
      }
    }
  }
}

if (problems.length > 0) {
  console.error(`Boundary violations:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log("boundaries ok");
