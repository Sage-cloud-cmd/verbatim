import { afterAll, expect, mock, test } from "bun:test";
import { openPage, untyped } from "../testing/page";

// The window of a browser as `openPage` makes it: no Popover API, like iOS before 17.
const page = await openPage();
afterAll(page.close);

// A module's body runs once, when it is first imported: this counts the first time anything asks
// for the polyfill.
let loads = 0;
mock.module("@oddbird/popover-polyfill", () => {
  loads += 1;
  return {};
});

const settled = async () => {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
};

test("menus get the popover polyfill only in a browser that has no Popover API", async () => {
  expect(loads).toBe(0);
  const prototype = (page.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement
    .prototype;

  // A browser with the API: Menu has no use for the polyfill.
  Object.defineProperty(prototype, "popover", { configurable: true, value: null });
  try {
    // `?…` makes each import a fresh run of the module, which decides once, when it is loaded.
    await import(untyped("./Menu.tsx?with-popover"));
    await settled();
    expect(loads).toBe(0);
  } finally {
    delete (prototype as Record<string, unknown>).popover;
  }

  // One without: iOS before 17, Chromium before 114.
  await import(untyped("./Menu.tsx?without-popover"));
  await settled();
  expect(loads).toBe(1);
});
