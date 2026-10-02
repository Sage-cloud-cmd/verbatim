import { expect, test } from "bun:test";
import { DEFAULT_PREFS, prefsFrom, prefsPatch } from "./prefs";

test("whatever storage holds, preferences come out well-formed", () => {
  for (const stored of [
    undefined,
    null,
    "launcher",
    [],
    {},
    { launcher: "false", panelPosition: "top" },
    { launcher: 0, panelPosition: { right: "16", top: 72 } },
    { panelPosition: { right: Number.NaN, top: 72 } },
    { panelPosition: { right: -5, top: 72 } },
    { panelPosition: { right: 16, top: 1e9 } },
  ]) {
    expect(prefsFrom(stored)).toEqual(DEFAULT_PREFS);
  }
  expect(prefsFrom({ launcher: false, panelPosition: { right: 40.4, top: 300 } })).toEqual({
    launcher: false,
    panelPosition: { right: 40, top: 300 },
  });
});

test("a write keeps only the valid fields", () => {
  expect(prefsPatch({ launcher: false, panelPosition: { right: "x" }, token: "abc" })).toEqual({
    launcher: false,
  });
  expect(prefsPatch({ panelPosition: null })).toEqual({ panelPosition: null });
  expect(prefsPatch("launcher")).toEqual({});
});
