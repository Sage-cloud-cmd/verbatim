import { expect, test } from "bun:test";
import { shouldReload } from "./newBuild";

test("a page that fails to load after a release reloads the tab once, not in a loop", () => {
  const now = Date.parse("2026-10-10T12:00:00Z");
  // Never reloaded for this: reload.
  expect(shouldReload(null, now)).toBe(true);
  // Reloaded a moment ago and the file is still missing: reloading again would only loop.
  expect(shouldReload(now - 2_000, now)).toBe(false);
  expect(shouldReload(now - 59_000, now)).toBe(false);
  // Hours later, in the same tab, another release: reload again.
  expect(shouldReload(now - 3 * 3_600_000, now)).toBe(true);
});
