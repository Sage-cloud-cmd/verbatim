import { expect, test } from "bun:test";
import { settlePairing } from "./extension";

/** Stands in for the page's message events: `say` is one bridge answering. */
function bridges() {
  let listener: ((ok: boolean) => void) | null = null;
  return {
    listen: (onAnswer: (ok: boolean) => void) => {
      listener = onAnswer;
      return () => {
        listener = null;
      };
    },
    say: (ok: boolean) => listener?.(ok),
    listening: () => listener !== null,
  };
}

test("a yes from the live bridge wins over an earlier no from a stale one", async () => {
  const page = bridges();
  const verdict = settlePairing(page.listen, 2_000, 300);
  page.say(false);
  setTimeout(() => page.say(true), 50);
  expect(await verdict).toBe(true);
  expect(page.listening()).toBe(false);
});

test("a lone no is final after the grace period, without waiting for the timeout", async () => {
  const page = bridges();
  const started = performance.now();
  const verdict = settlePairing(page.listen, 5_000, 50);
  page.say(false);
  expect(await verdict).toBe(false);
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(page.listening()).toBe(false);
});

test("no answer at all is null, not a refusal", async () => {
  const page = bridges();
  expect(await settlePairing(page.listen, 50, 20)).toBeNull();
  expect(page.listening()).toBe(false);
});
