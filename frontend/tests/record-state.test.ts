/**
 * 钉住录音的纯逻辑（frontend/src/dialogs/recordState.ts）。
 *
 * 三件事在这里防守：
 *   1. **时长上限来自后端那一份常量**。写死一个 3600 在前端，后端哪天改了
 *      就变成「录完才被拒绝」——而录音是不可重来的现场输入。
 *   2. **不支持的原因要说对**。http 页面拿不到麦克风，那不是浏览器的问题；
 *      让用户去换浏览器等于让他做一件必然无效的事。
 *   3. **四种设备错误各有各的动作**。合并成一句「无法开始录制」等于让用户猜。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_MEDIA_SECONDS } from "../src/api/tasks.ts";
import {
  MAX_RECORDING_SECONDS,
  RECORDING_MIME_CHOICES,
  describeRecorderError,
  formatClock,
  pickRecordingMime,
  reachedRecordingLimit,
  recordingExtension,
  recordingFileName,
  recordingLimitText,
  recordingSupport,
} from "../src/dialogs/recordState.ts";

const OK = { secureContext: true, hasMediaDevices: true, hasRecorder: true, mime: "audio/webm" };

test("上限就是后端的 MAX_MEDIA_SECONDS，不是前端另写的一个 3600", () => {
  assert.equal(MAX_RECORDING_SECONDS, MAX_MEDIA_SECONDS);
  assert.equal(MAX_RECORDING_SECONDS, 3600);
  assert.match(recordingLimitText(), /60 分钟/);
});

test("到点判定用 >=：59:59 还能录，60:00 必须停", () => {
  assert.equal(reachedRecordingLimit(3599), false);
  assert.equal(reachedRecordingLimit(3600), true);
  assert.equal(reachedRecordingLimit(3600.4), true);
});

test("编码按候选表顺序挑第一个能用的", () => {
  assert.equal(pickRecordingMime(() => true), "audio/webm;codecs=opus");
  assert.equal(pickRecordingMime((type) => type === "audio/mp4"), "audio/mp4");
  assert.equal(
    pickRecordingMime((type) => type === "audio/webm"),
    "audio/webm",
    "opus 不支持时要退到裸 webm，而不是直接放弃",
  );
  assert.equal(pickRecordingMime(() => false), "");
  assert.deepEqual([...RECORDING_MIME_CHOICES], [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
  ]);
});

test("非安全上下文说的是「不是 HTTPS」，不是「浏览器不支持」", () => {
  const support = recordingSupport({ ...OK, secureContext: false });
  assert.equal(support.supported, false);
  assert.match(support.reason, /HTTPS/);
  assert.doesNotMatch(support.reason, /此浏览器不支持/);
});

test("缺 MediaRecorder / 缺编码 / 缺 mediaDevices 都归到「换用文件上传」", () => {
  for (const patch of [
    { hasMediaDevices: false },
    { hasRecorder: false },
    { mime: "" },
  ]) {
    const support = recordingSupport({ ...OK, ...patch });
    assert.equal(support.supported, false);
    assert.match(support.reason, /MediaRecorder/);
  }
});

test("一切就绪时不留任何提示文案", () => {
  assert.deepEqual(recordingSupport(OK), { supported: true, reason: "" });
});

test("计时是 MM:SS，负数与小数不会渲染出乱七八糟的东西", () => {
  assert.equal(formatClock(0), "00:00");
  assert.equal(formatClock(9.9), "00:09");
  assert.equal(formatClock(61), "01:01");
  assert.equal(formatClock(3599), "59:59");
  assert.equal(formatClock(-5), "00:00");
});

test("mp4 存成 .m4a，其余存成 .webm", () => {
  assert.equal(recordingExtension("audio/mp4"), "m4a");
  assert.equal(recordingExtension("audio/webm;codecs=opus"), "webm");
  assert.equal(recordingExtension(""), "webm");
});

test("文件名带时间戳，且不含冒号与点（Windows 文件系统不收）", () => {
  const name = recordingFileName("audio/webm", new Date("2026-09-07T12:34:56.789Z"));
  assert.equal(name, "recording-2026-09-07T12-34-56-789Z.webm");
  assert.ok(!name.slice(0, -5).includes(":"));
});

test("四种设备错误各说各的解决动作", () => {
  const of = (name: string) => {
    const error = new Error("boom");
    error.name = name;
    return describeRecorderError(error);
  };
  assert.match(of("NotAllowedError"), /权限/);
  assert.match(of("NotFoundError"), /没有找到麦克风/);
  assert.match(of("NotReadableError"), /被其他程序占用/);
  // 三条文案必须互不相同，否则分支等于白写。
  const all = [of("NotAllowedError"), of("NotFoundError"), of("NotReadableError")];
  assert.equal(new Set(all).size, 3);
});

test("没见过的错误照样给一句人话，而不是 [object Object]", () => {
  assert.match(describeRecorderError(new Error("something odd")), /something odd/);
  assert.match(describeRecorderError({}), /无法开始录制/);
  assert.match(describeRecorderError(null), /无法开始录制/);
});
