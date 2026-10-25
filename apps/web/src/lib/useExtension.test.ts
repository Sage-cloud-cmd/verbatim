import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement } from "react";
import { openPage } from "../testing/page";
import type { ExtensionPresence } from "./extension";
import { useExtensionPresence } from "./useExtension";

const page = await openPage();
const scope = globalThis as unknown as Record<string, unknown>;
const view = page.window as unknown as Record<string, unknown> & EventTarget;
const ORIGIN = "http://verbatim.test";

// This browser's storage, and an extension that answers the page's pings (or is not installed).
const kept = new Map<string, string>();
const before = { localStorage: scope.localStorage };
scope.localStorage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
};
let installed: ExtensionPresence | null = null;
const windowBefore = { location: view.location, postMessage: view.postMessage };
view.location = { origin: ORIGIN };
view.postMessage = (message: { type?: string }) => {
  if (message.type !== "verbatim.ping" || !installed) return;
  const answer = { type: "verbatim.present", ...installed };
  setTimeout(() => {
    const event = Object.assign(new (view.Event as typeof Event)("message"), {
      data: answer,
      source: page.window,
      origin: ORIGIN,
    });
    page.window.dispatchEvent(event);
  }, 20);
};
afterAll(async () => {
  Object.assign(view, windowBefore);
  if (before.localStorage === undefined) delete scope.localStorage;
  else scope.localStorage = before.localStorage;
  await page.close();
});

beforeEach(() => {
  jest.useFakeTimers();
  kept.clear();
  installed = null;
});
afterEach(() => {
  jest.useRealTimers();
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

/** What the page shows about the extension, render by render. */
async function watch() {
  const shown: string[] = [];
  const Shows = () => {
    const { presence, live } = useExtensionPresence();
    const what =
      presence === undefined
        ? "checking"
        : presence === null
          ? "absent"
          : `${presence.version}${presence.paired ? " paired" : ""}`;
    return createElement("p", null, `${what}${live ? "" : " (last time)"}`);
  };
  const mounted = await page.mount(createElement(Shows), (container) =>
    shown.push(container.textContent ?? ""),
  );
  return { shown, now: () => mounted.container.textContent, unmount: mounted.unmount };
}

test("without the extension the page says so at once when it said so last time", async () => {
  kept.set("verbatim:extension", "absent");
  const page1 = await watch();
  // Not a spinner while a silent extension times out: the last word, then the same word, live.
  expect(page1.shown[0]).toBe("absent (last time)");
  expect(page1.shown).not.toContain("checking");
  await wait(2_000);
  expect(page1.now()).toBe("absent");
  await page1.unmount();
});

test("what the extension says now replaces the last word, and is the next page's", async () => {
  kept.set("verbatim:extension", "absent");
  installed = { paired: true, version: "0.5.0" };
  const first = await watch();
  expect(first.shown[0]).toBe("absent (last time)");
  await wait(500);
  expect(first.now()).toBe("0.5.0 paired");
  await first.unmount();

  // Removed since: the next page opens on 「connected」, and learns otherwise.
  installed = null;
  const next = await watch();
  expect(next.shown[0]).toBe("0.5.0 paired (last time)");
  await wait(2_000);
  expect(next.now()).toBe("absent");
  await next.unmount();
});

test("a browser that never asked, or keeps something unreadable, checks first", async () => {
  const fresh = await watch();
  expect(fresh.shown[0]).toBe("checking (last time)");
  await fresh.unmount();
  for (const unreadable of ["{not json", "{}", '{"paired":"yes","version":5}']) {
    kept.set("verbatim:extension", unreadable);
    const damaged = await watch();
    expect([unreadable, damaged.shown[0]]).toEqual([unreadable, "checking (last time)"]);
    await damaged.unmount();
  }
});
