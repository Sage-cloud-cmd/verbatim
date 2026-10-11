import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement } from "react";
import { openPage } from "../testing/page";
import { useReveal } from "./useReveal";

const page = await openPage();
afterAll(page.close);
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

const Shown = ({ text }: { text: string | null }) =>
  createElement("p", null, useReveal(text) ?? "(nothing)");

/** Renders the hook's value and keeps everything it showed, in order. */
async function reveal(first: string | null) {
  const shown: string[] = [];
  const view = await page.mount(createElement(Shown, { text: first }), (container) =>
    shown.push(container.textContent ?? ""),
  );
  return {
    set: (text: string | null) => view.render(createElement(Shown, { text })),
    /** What was shown since the last call. */
    since: () => shown.splice(0),
  };
}

const START = "第一段已经写好了。";
const MORE = `${START}${"接着又写了一些新的内容。".repeat(4)}`;

test("text added to what is shown is let out a little at a time", async () => {
  const text = await reveal(START);
  text.since();
  await text.set(MORE);
  await wait(500);
  const partway = text.since();
  expect(partway.at(-1)?.length).toBeGreaterThan(START.length);
  expect(partway.at(-1)?.length).toBeLessThan(MORE.length);
  for (const seen of partway) expect(MORE.startsWith(seen)).toBe(true);
  await wait(700);
  expect(text.since().at(-1)).toBe(MORE);
});

test("text that does not continue what is shown appears whole, not typed out again", async () => {
  const text = await reveal(MORE);
  text.since();
  // A long text's window moving on: the start is gone, a little is new at the end.
  const moved = `${MORE.slice(10)}末尾新增的一句。`;
  await text.set(moved);
  await wait(1_200);
  const after = text.since();
  expect(after.length).toBeGreaterThan(0);
  for (const seen of after) expect(seen).toBe(moved);
});

test("nothing to show is nothing at once, with no last look at the old text", async () => {
  const text = await reveal(MORE);
  text.since();
  await text.set(null);
  await wait(100);
  const after = text.since();
  expect(after.length).toBeGreaterThan(0);
  for (const seen of after) expect(seen).toBe("(nothing)");
});
