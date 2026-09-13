/**
 * 钉住播放倍速的算术（frontend/src/player/rate.ts）。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clampRate,
  DEFAULT_RATE,
  PLAYBACK_RATES,
  rateLabel,
  readRate,
  stepRate,
  writeRate,
} from "../src/player/rate.ts";

test("档位是 0.75 / 1 / 1.25 / 1.5 / 2，升序", () => {
  assert.deepEqual([...PLAYBACK_RATES], [0.75, 1, 1.25, 1.5, 2]);
  assert.equal(DEFAULT_RATE, 1);
});

test("非档位的值落到最近的一档，而不是被夹到区间端点", () => {
  assert.equal(clampRate(1.1), 1, "1.1 离 1 最近（0.1），不是离 1.25 最近（0.15）");
  assert.equal(clampRate(1.2), 1.25);
  assert.equal(clampRate(0.9), 1);
  assert.equal(clampRate(3), 2);
  assert.equal(clampRate(0.1), 0.75);
  assert.equal(clampRate(Number.NaN), 1);
});

test("[ / ] 一次走一档，到头就停住不回绕", () => {
  assert.equal(stepRate(1, 1), 1.25);
  assert.equal(stepRate(1, -1), 0.75);
  assert.equal(stepRate(0.75, -1), 0.75, "已经最慢，再按 [ 不该跳到 2×");
  assert.equal(stepRate(2, 1), 2, "已经最快，再按 ] 不该跳回 0.75×");
});

test("从一个不在档位上的旧偏好起步，也走到相邻档", () => {
  assert.equal(stepRate(1.1, 1), 1.25, "1.1 先归到最近的 1×，再快一档");
  assert.equal(stepRate(1.1, -1), 0.75);
});

test("药丸上的文字不带多余的 0", () => {
  assert.equal(rateLabel(1), "1×");
  assert.equal(rateLabel(1.25), "1.25×");
  assert.equal(rateLabel(2), "2×");
});

test("偏好读写：读不出数字回到 1，绝不产生 NaN（那会让播放器静音卡死）", () => {
  assert.equal(readRate(null), 1);
  assert.equal(readRate(""), 1);
  assert.equal(readRate("  "), 1);
  assert.equal(readRate("abc"), 1);
  assert.equal(readRate("0"), 1);
  assert.equal(readRate("-2"), 1);
  assert.equal(readRate("1.5"), 1.5);
  assert.equal(writeRate(1.5), "1.5");
  assert.equal(writeRate(1.1), "1");
});
