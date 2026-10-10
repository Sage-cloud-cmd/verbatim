import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { openPage, untyped } from "../../testing/page";

const page = await openPage();
afterAll(page.close);
const { Thinking } = (await import(untyped("./Thinking.tsx"))) as {
  Thinking: FunctionComponent<{ text: string; done: boolean }>;
};

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

/** Numbered lines of thinking, about 30 characters each. */
const lines = (from: number, to: number) =>
  Array.from(
    { length: to - from },
    (_, i) => `第 ${from + i} 行：模型在想这一段该怎么概括才不丢要点。`,
  ).join("\n");
const LONG = lines(0, 1_000);

async function openThinking(text: string, done = false) {
  const view = await page.mount(createElement(Thinking, { text, done }));
  await wait(1_200);
  const body = () => view.container.querySelector(".notes-thinking-body") as HTMLElement | null;
  return {
    /** The thinking that is on the page, line by line; null while the panel is folded. */
    shown: () => body()?.textContent?.split("\n") ?? null,
    body,
    update: async (next: string, nowDone = done) => {
      await view.render(createElement(Thinking, { text: next, done: nowDone }));
      await wait(1_200);
    },
    toggle: () =>
      page.fire(view.container.querySelector(".notes-thinking-head") as HTMLElement, "click"),
  };
}

test("while the model thinks, only the recent lines of long thinking are on the page", async () => {
  const thinking = await openThinking(LONG);
  const shown = thinking.shown() ?? [];
  expect(shown.at(-1)).toBe(LONG.split("\n").at(-1));
  // A few thousand characters, whole lines only: far more than the five on show, far less than all.
  expect(shown.join("\n").length).toBeLessThan(4_500);
  expect(shown.length).toBeGreaterThan(50);
  expect(shown[0]).toMatch(/^第 \d+ 行：/);

  await thinking.update(`${LONG}\n${lines(1_000, 1_010)}`);
  const later = thinking.shown() ?? [];
  expect(later.at(-1)).toStartWith("第 1009 行");
  expect(later.join("\n").length).toBeLessThan(4_500);
});

test("a reader who scrolled up keeps the lines above them while more arrives", async () => {
  const thinking = await openThinking(LONG);
  const top = thinking.shown()?.[0];
  // Scrolled away from the newest lines.
  const box = Object.assign(thinking.body() as HTMLElement, {
    scrollTop: 0,
    scrollHeight: 2_000,
    clientHeight: 110,
  });
  await page.fire(box, "scroll");

  await thinking.update(`${LONG}\n${lines(1_000, 1_200)}`);
  expect(thinking.shown()?.[0]).toBe(top);
  expect(thinking.shown()?.at(-1)).toStartWith("第 1199 行");
});

test("once the thinking is done, opening the panel shows all of it", async () => {
  const thinking = await openThinking(LONG);
  await thinking.update(LONG, true);
  expect(thinking.shown()).toBeNull();
  await thinking.toggle();
  expect(thinking.shown()).toEqual(LONG.split("\n"));
});
