import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { QueryClient as Client } from "@tanstack/react-query";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../../testing/page";

const page = await openPage();
afterAll(page.close);
const { QueryClient } = await import("@tanstack/react-query");
const { Toaster, showToast } = (await import(untyped("../../components/toast.tsx"))) as {
  Toaster: FunctionComponent;
  showToast: (text: string) => number;
};
const queue = (await import(untyped("./deleteQueue.ts"))) as {
  scheduleDelete: (client: Client, id: string, title: string) => void;
  undoDelete: (id: string) => void;
  flushDeletes: (client: Client, keepalive?: boolean) => Promise<unknown>;
  usePendingDeletes: () => ReadonlyMap<string, number | null>;
};

const realFetch = globalThis.fetch;
let deleted: string[] = [];
beforeEach(() => {
  jest.useFakeTimers();
  deleted = [];
  // The server: every DELETE succeeds and is noted.
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (init.method === "DELETE") deleted.push(String(url).replace("/api/videos/", ""));
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  // Nothing left for the next test: every window closes, every toast goes.
  await wait(20_000);
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

/** The library as far as deleting goes: which videos are hidden, and the toasts. */
async function openLibrary() {
  const client = new QueryClient();
  const Hidden = () =>
    createElement("output", null, [...queue.usePendingDeletes().keys()].join(","));
  const view = await page.mount(
    createElement("div", null, createElement(Hidden), createElement(Toaster)),
  );
  const toasts = () => [...view.container.querySelectorAll(".toast:not([data-leaving='true'])")];
  return {
    client,
    delete: (id: string, title = `视频 ${id}`) =>
      page.settle(() => queue.scheduleDelete(client, id, title)),
    hidden: () => view.container.querySelector("output")?.textContent ?? "",
    /** The words of every toast on screen, 「撤销」 included where there is one. */
    toasts: () => toasts().map((toast) => toast.textContent),
    undoToast: () => view.container.querySelector(".toast[data-tone='undo']"),
    countdown: () => view.container.querySelector(".toast-countdown"),
    /** The pointer comes onto the undo toast, and leaves it. */
    pointerOnto: () => page.fire(view.container.querySelector(".toast") as Element, "pointerover"),
    pointerOff: () => page.fire(view.container.querySelector(".toast") as Element, "pointerout"),
    pressUndo: async () => {
      const button = view.container.querySelector(".toast-action");
      if (!button) throw new Error("no 撤销 on screen");
      await page.fire(button, "click");
    },
  };
}

test("deletes in a row share one toast, and its 撤销 brings every one of them back", async () => {
  const library = await openLibrary();
  for (const id of ["a", "b", "c", "d"]) {
    await library.delete(id);
    await wait(400);
  }
  expect(library.hidden()).toBe("a,b,c,d");
  expect(library.toasts()).toEqual(["已删除 4 个视频撤销"]);

  await library.pressUndo();
  expect(library.hidden()).toBe("");
  await wait(10_000);
  expect(deleted).toEqual([]);
  expect(library.toasts()).toEqual([]);
});

test("the toast for a second delete is the first one changed in place, its countdown started over", async () => {
  const library = await openLibrary();
  await library.delete("a", "线性代数 第 3 讲");
  expect(library.toasts()).toEqual(["已删除「线性代数 第 3 讲」撤销"]);
  const toast = library.undoToast();
  const countdown = library.countdown();

  await wait(2_000);
  await library.delete("b");
  // The same element, so it does not drop in again; a new bar, so the countdown runs from full.
  expect(library.undoToast()).toBe(toast);
  expect(library.countdown()).not.toBe(countdown);
});

test("what is not undone is sent once the window after the last delete has closed", async () => {
  const library = await openLibrary();
  await library.delete("a");
  await wait(4_000);
  await library.delete("b");
  await wait(5_000);
  // Nine seconds after the first delete, but only five after the last: both can still come back.
  expect(deleted).toEqual([]);
  expect(library.toasts()).toEqual(["已删除 2 个视频撤销"]);

  await wait(1_500);
  expect(deleted.sort()).toEqual(["a", "b"]);
  expect(library.toasts()).toEqual([]);
  expect(library.hidden()).toBe("");
});

test("other toasts never push the undo toast off the screen", async () => {
  const library = await openLibrary();
  await library.delete("a");
  for (const text of ["一", "二", "三", "四"]) await page.settle(() => void showToast(text));
  expect(library.toasts()).toEqual(["已删除「视频 a」撤销", "三", "四"]);

  await library.pressUndo();
  await wait(10_000);
  expect(deleted).toEqual([]);
});

test("one video brought back from its own page leaves the rest pending, and the toast says so", async () => {
  const library = await openLibrary();
  for (const id of ["a", "b", "c"]) await library.delete(id);
  await page.settle(() => queue.undoDelete("b"));
  expect(library.hidden()).toBe("a,c");
  expect(library.toasts()).toEqual(["已删除 2 个视频撤销"]);

  await wait(7_000);
  expect(deleted.sort()).toEqual(["a", "c"]);
});

test("leaving the page sends every pending delete at once, each only once", async () => {
  const library = await openLibrary();
  await library.delete("a");
  await library.delete("b");
  // Signing out and the page closing can both ask, one right after the other.
  await page.settle(() => {
    void queue.flushDeletes(library.client, true);
    void queue.flushDeletes(library.client, true);
  });
  expect(deleted.sort()).toEqual(["a", "b"]);
  expect(library.toasts()).toEqual([]);

  // Nor does the window that was running send them again.
  await wait(10_000);
  expect(deleted).toHaveLength(2);
});

test("a delete already on its way cannot be called back", async () => {
  const library = await openLibrary();
  let arrive = () => {};
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => {
      arrive = () => resolve(new Response(null, { status: 204 }));
    })) as unknown as typeof fetch;
  await library.delete("a");
  await wait(7_000);
  // The video's own page still offers 撤销 until the list catches up.
  await page.settle(() => queue.undoDelete("a"));
  expect(library.hidden()).toBe("a");
  await page.settle(arrive);
  expect(library.hidden()).toBe("");
});

test("the delete waits while the pointer is on the undo toast, then goes after the time it had left", async () => {
  const library = await openLibrary();
  await library.delete("a");
  await wait(4_000);
  await library.pointerOnto();
  // Far past the six seconds: a hand on the way to 撤销 is not out of time.
  await wait(30_000);
  expect(deleted).toEqual([]);
  expect(library.hidden()).toBe("a");

  await library.pointerOff();
  // Two of the six seconds were left.
  await wait(1_900);
  expect(deleted).toEqual([]);
  await wait(300);
  expect(deleted).toEqual(["a"]);
});

test("a delete made while the toast is held starts the window over, to run once the toast is let go", async () => {
  const library = await openLibrary();
  await library.delete("a");
  await wait(4_000);
  await library.pointerOnto();
  await library.delete("b");
  await wait(30_000);
  expect(deleted).toEqual([]);
  expect(library.toasts()).toEqual(["已删除 2 个视频撤销"]);

  await library.pointerOff();
  // The whole window again, not the two seconds the first delete had left.
  await wait(5_800);
  expect(deleted).toEqual([]);
  await wait(400);
  expect(deleted.sort()).toEqual(["a", "b"]);
});
