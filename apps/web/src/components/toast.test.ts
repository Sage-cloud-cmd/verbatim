import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../testing/page";

const page = await openPage();
afterAll(page.close);
const { Toaster, showToast, dismissToast } = (await import(untyped("./toast.tsx"))) as {
  Toaster: FunctionComponent;
  showToast: (
    text: string,
    options?: {
      tone?: "info" | "undo";
      action?: { label: string; onClick: () => void };
      durationMs?: number;
      onHold?: () => void;
      onRelease?: () => void;
    },
  ) => number;
  dismissToast: (id: number) => void;
};

beforeEach(() => jest.useFakeTimers());
afterEach(async () => {
  // Nothing left for the next test: every toast goes.
  await wait(20_000);
  jest.useRealTimers();
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

const undo = (onHold?: () => void, onRelease?: () => void) =>
  showToast("已删除「一个视频」", {
    tone: "undo",
    durationMs: 6_000,
    action: { label: "撤销", onClick: () => {} },
    onHold,
    onRelease,
  });

async function openToasts() {
  const view = await page.mount(createElement(Toaster));
  const toast = () => view.container.querySelector(".toast:not([data-leaving='true'])");
  return {
    /** The words of the toasts on screen. */
    shown: () =>
      [...view.container.querySelectorAll(".toast:not([data-leaving='true'])")].map(
        (t) => t.textContent,
      ),
    /** The countdown bar's own style. */
    bar: () => view.container.querySelector(".toast-countdown")?.getAttribute("style") ?? "",
    pointerOnto: () => page.fire(toast() as Element, "pointerover"),
    pointerOff: () => page.fire(toast() as Element, "pointerout"),
    focusOnto: () => page.fire(toast() as Element, "focusin"),
    focusOff: () => page.fire(toast() as Element, "focusout"),
  };
}

test("a toast with something to press stands still while the pointer is on it, then goes after the time it had left", async () => {
  const toasts = await openToasts();
  await page.settle(() => void undo());
  await wait(4_000);
  expect(toasts.shown()).toEqual(["已删除「一个视频」撤销"]);

  await toasts.pointerOnto();
  expect(toasts.bar()).toContain("paused");
  await wait(30_000);
  expect(toasts.shown()).toEqual(["已删除「一个视频」撤销"]);

  // Two of its six seconds were left.
  await toasts.pointerOff();
  expect(toasts.bar()).toContain("running");
  await wait(1_900);
  expect(toasts.shown()).toEqual(["已删除「一个视频」撤销"]);
  await wait(200);
  expect(toasts.shown()).toEqual([]);
});

test("keyboard focus on it holds it too", async () => {
  const toasts = await openToasts();
  await page.settle(() => void undo());
  await wait(4_000);
  await toasts.focusOnto();
  await wait(30_000);
  expect(toasts.shown()).toHaveLength(1);

  await toasts.focusOff();
  await wait(2_100);
  expect(toasts.shown()).toEqual([]);
});

test("held by the pointer and by focus, it runs on only when neither is on it", async () => {
  const toasts = await openToasts();
  await page.settle(() => void undo());
  await toasts.pointerOnto();
  await toasts.focusOnto();
  await toasts.pointerOff();
  await wait(30_000);
  expect(toasts.shown()).toHaveLength(1);

  await toasts.focusOff();
  await wait(6_100);
  expect(toasts.shown()).toEqual([]);
});

test("a toast with nothing to press is not held", async () => {
  const toasts = await openToasts();
  await page.settle(() => void showToast("已复制"));
  await page.fire(document.querySelector(".toast") as Element, "pointerover");
  await wait(4_100);
  expect(toasts.shown()).toEqual([]);
});

test("whoever keeps a clock beside the toast is told once when it stops and once when it runs again", async () => {
  const toasts = await openToasts();
  const told: string[] = [];
  await page.settle(
    () =>
      void undo(
        () => told.push("hold"),
        () => told.push("release"),
      ),
  );
  await toasts.pointerOnto();
  await toasts.focusOnto();
  expect(told).toEqual(["hold"]);
  await toasts.pointerOff();
  expect(told).toEqual(["hold"]);
  await toasts.focusOff();
  expect(told).toEqual(["hold", "release"]);
});

test("a toast taken away while it is held lets go first", async () => {
  const toasts = await openToasts();
  const told: string[] = [];
  let id = 0;
  await page.settle(() => {
    id = undo(
      () => told.push("hold"),
      () => told.push("release"),
    );
  });
  await toasts.pointerOnto();
  await page.settle(() => dismissToast(id));
  expect(told).toEqual(["hold", "release"]);
  await wait(1_000);
  expect(toasts.shown()).toEqual([]);
});
