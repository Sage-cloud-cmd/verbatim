import { afterAll, expect, test } from "bun:test";
import { openPage, untyped } from "../testing/page";

const page = await openPage();
afterAll(page.close);
const { ensurePopovers } = (await import(untyped("./Menu.tsx"))) as {
  ensurePopovers: (elementPrototype: object, load: () => Promise<unknown>) => boolean;
};

test("menus get the popover polyfill only in a browser that has no Popover API", async () => {
  let asked = 0;
  const load = async () => {
    asked += 1;
  };

  // iOS before 17, Chromium before 114: nothing of the API on elements.
  expect(ensurePopovers({}, load)).toBe(true);
  expect(asked).toBe(1);

  // A browser with it has no use for the polyfill, whatever `popover` holds there.
  expect(ensurePopovers({ popover: null }, load)).toBe(false);
  expect(ensurePopovers({ popover: "auto" }, load)).toBe(false);
  expect(asked).toBe(1);
});

test("a polyfill that cannot be loaded leaves the menus as they were, without an error", async () => {
  const unhandled: unknown[] = [];
  const onRejection = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    expect(ensurePopovers({}, () => Promise.reject(new Error("offline")))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onRejection);
  }
});
