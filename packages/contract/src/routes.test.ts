import { expect, test } from "bun:test";
import { routes } from "./routes";

// Clients build URLs from `path` and servers validate with `params`; the two must name the same keys.
test("every :param in a route path has a params schema key, and nothing else", () => {
  for (const [name, route] of Object.entries(routes)) {
    const inPath = [...route.path.matchAll(/:([a-zA-Z]+)/g)].map((m) => m[1] ?? "").sort();
    const inSchema = "params" in route ? Object.keys(route.params.shape).sort() : [];
    expect({ name, keys: inSchema }).toEqual({ name, keys: inPath });
  }
});

test("method + path pairs are unique", () => {
  const seen = Object.values(routes).map((r) => `${r.method} ${r.path}`);
  expect(new Set(seen).size).toBe(seen.length);
});
