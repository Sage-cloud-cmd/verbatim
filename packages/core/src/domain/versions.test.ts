import { expect, test } from "bun:test";
import { isNewerVersion } from "./versions";

test("compares versions part by part as numbers", () => {
  expect(isNewerVersion("0.2.10", "0.2.9")).toBe(true);
  expect(isNewerVersion("0.2.9", "0.2.10")).toBe(false);
  expect(isNewerVersion("0.3", "0.2.9")).toBe(true);
  expect(isNewerVersion("1.0.0.1", "1.0")).toBe(true);
});

test("the same version is not newer, whatever the trailing zeros", () => {
  expect(isNewerVersion("0.2.2", "0.2.2")).toBe(false);
  expect(isNewerVersion("1.0.0", "1.0")).toBe(false);
});

test("anything that is not a manifest version is never newer", () => {
  for (const latest of ["", "<!doctype html>", "0.3.0-beta", "v0.3.0", "1.2.3.4.5"]) {
    expect(isNewerVersion(latest, "0.2.2")).toBe(false);
  }
  expect(isNewerVersion("0.3.0", "dev")).toBe(false);
});
