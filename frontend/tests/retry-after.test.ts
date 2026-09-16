/**
 * 429 的倒计时得说真话。
 *
 * 服务端现在会算出准确的解封时刻并放进 `Retry-After`（见 services/abuse.py）。
 * 客户端这一侧只要有一处读错——头名写错、单位当成毫秒、负数照单全收——界面
 * 就会承诺一个兑现不了的时刻：短了用户点下去又是一个 429，长了白等。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { retryAfterMs } from "../src/api/client.ts";
import { IDLE_RATE_LIMIT, reduceRateLimit } from "../src/auth/authState.ts";

function responseWith(headers: Record<string, string>): Response {
  return { headers: new Headers(headers) } as Response;
}

test("Retry-After 按秒解析成毫秒", () => {
  assert.equal(retryAfterMs(responseWith({ "Retry-After": "42" })), 42_000);
  assert.equal(retryAfterMs(responseWith({ "retry-after": "1" })), 1_000);
});

test("没有这个头、或者值不是一个可用的秒数时返回 null", () => {
  assert.equal(retryAfterMs(responseWith({})), null);
  // HTTP 日期形式本站不发；当成 0 秒会让界面立刻放人点，等于没有冷却。
  assert.equal(retryAfterMs(responseWith({ "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" })), null);
  assert.equal(retryAfterMs(responseWith({ "Retry-After": "-5" })), null);
});

test("服务端给了时长就照着它倒数，而不是本地那两档固定冷却", () => {
  const state = reduceRateLimit(IDLE_RATE_LIMIT, {
    type: "limited",
    now: 1_000,
    retryAfterMs: retryAfterMs(responseWith({ "Retry-After": "25" })),
  });
  assert.equal(state.until, 1_000 + 25_000);
});

test("服务端没说时长时仍然回落到本地冷却，而不是不冷却", () => {
  const state = reduceRateLimit(IDLE_RATE_LIMIT, {
    type: "limited",
    now: 1_000,
    retryAfterMs: retryAfterMs(responseWith({})),
  });
  assert.ok(state.until > 1_000, "没有 Retry-After 就不冷却，等于连点到底");
});
