import { expect, test } from "bun:test";
import { createSignInGuard } from "./sign-in-guard";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test("five attempts pause an account until the oldest is fifteen minutes old", () => {
  let now = 0;
  const guard = createSignInGuard({ now: () => now });
  for (let i = 0; i < 5; i++) {
    expect(guard.begin("a@example.test").ok).toBe(true);
    now += MINUTE;
  }
  now = 15 * MINUTE - 1000;
  expect(guard.begin("a@example.test")).toEqual({ ok: false, retryAfterSeconds: 1 });
  // Being refused is not an attempt: asking again does not push the pause back.
  now = 15 * MINUTE;
  expect(guard.begin("a@example.test").ok).toBe(true);
});

test("thirty attempts in a day pause an account until the day's first is a day old", () => {
  let now = 0;
  const guard = createSignInGuard({ now: () => now });
  // Three minutes apart never trips the fifteen-minute rule.
  for (let i = 0; i < 30; i++) {
    expect(guard.begin("a@example.test").ok).toBe(true);
    now += 3 * MINUTE;
  }
  expect(guard.begin("a@example.test")).toEqual({
    ok: false,
    retryAfterSeconds: (24 * HOUR - 90 * MINUTE) / 1000,
  });
  now = 24 * HOUR;
  expect(guard.begin("a@example.test").ok).toBe(true);
});

test("when it cannot track more emails it makes new ones wait instead of forgetting a pause", () => {
  let now = 0;
  const guard = createSignInGuard({ now: () => now, maxTracked: 2 });
  for (let i = 0; i < 5; i++) guard.begin("victim@example.test");
  guard.begin("filler@example.test");
  expect(guard.begin("flood@example.test").ok).toBe(false);
  expect(guard.begin("victim@example.test").ok).toBe(false);
  // Emails nobody has tried for a day make room again.
  now = 24 * HOUR;
  expect(guard.begin("flood@example.test").ok).toBe(true);
});
