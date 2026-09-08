/**
 * 钉住「上次听到哪儿」的三条判据（frontend/src/player/resume.ts）。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  decideResume,
  readSavedTime,
  RESUME_END_MARGIN_SECONDS,
  RESUME_MIN_SECONDS,
  RESUME_WRITE_INTERVAL_MS,
  writeSavedTime,
} from "../src/player/resume.ts";

test("常规情形：续到上次的位置", () => {
  assert.deepEqual(decideResume({ saved: 420, duration: 720 }), {
    resume: true,
    seconds: 420,
    reason: "ok",
  });
});

test("没存过 / 存了个 0 就不续", () => {
  assert.equal(decideResume({ saved: null, duration: 720 }).resume, false);
  assert.equal(decideResume({ saved: 0, duration: 720 }).reason, "none");
  assert.equal(decideResume({ saved: Number.NaN, duration: 720 }).reason, "none");
});

test("不到 10 秒不续：那是「刚点开就走」，续到 7 秒只会让人以为进度条坏了", () => {
  assert.equal(decideResume({ saved: RESUME_MIN_SECONDS - 0.1, duration: 720 }).reason, "too-early");
  assert.equal(decideResume({ saved: RESUME_MIN_SECONDS, duration: 720 }).resume, true);
});

test("离结尾 15 秒以内不续：已经听完了，续播等于每次回来都停在片尾", () => {
  assert.equal(
    decideResume({ saved: 720 - RESUME_END_MARGIN_SECONDS, duration: 720 }).reason,
    "finished",
  );
  assert.equal(decideResume({ saved: 720 - RESUME_END_MARGIN_SECONDS - 1, duration: 720 }).resume, true);
});

test("读不到时长（B 站 / 抖音）时只看秒数，不因此拒绝续播", () => {
  assert.equal(decideResume({ saved: 300, duration: null }).resume, true);
});

test("地址里带 #t= 时深链一律优先：那是用户此刻的明确意图", () => {
  const decision = decideResume({ saved: 420, duration: 720, deepLink: 100 });
  assert.equal(decision.resume, false);
  assert.equal(decision.reason, "deeplink");
  // 深链是 0 秒也算深链（用户就是要从头看）
  assert.equal(decideResume({ saved: 420, duration: 720, deepLink: 0 }).reason, "deeplink");
});

test("偏好读写：垃圾值当没存过，写出来只保留一位小数", () => {
  assert.equal(readSavedTime(null), null);
  assert.equal(readSavedTime(""), null);
  assert.equal(readSavedTime("abc"), null);
  assert.equal(readSavedTime("-3"), null);
  assert.equal(readSavedTime("12.34"), 12.34);
  assert.equal(writeSavedTime(12.345), "12.3");
  assert.equal(writeSavedTime(-1), "0");
});

test("写入节奏是 5 秒一次（播放中）", () => {
  assert.equal(RESUME_WRITE_INTERVAL_MS, 5000);
});
