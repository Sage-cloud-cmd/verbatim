/**
 * 钉住扩展连接的状态机（frontend/src/dialogs/extensionState.ts）。
 *
 * 归约函数的输入来自 `window.postMessage` —— 一条**任何页面脚本都能往里写**的
 * 通道。所以这里既要保证正常消息被正确吸收，也要保证形状不对的消息一律被无视
 * （返回 null），而不是把 undefined 当成「已连接」。来源校验（event.source ===
 * window）在 workbench/useExtensionBridge.ts 里，那一层拦的是「谁发的」，
 * 这一层拦的是「发了什么」。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EXTENSION_COPY,
  PAIR_TIMEOUT_MS,
  bookmarkletSource,
  extensionState,
  reduceExtensionMessage,
} from "../src/dialogs/extensionState.ts";

const NONE = { present: false, paired: false };

test("三态：没检测到 / 检测到但没连 / 已连接", () => {
  assert.equal(extensionState(NONE), "absent");
  assert.equal(extensionState({ present: true, paired: false }), "present");
  assert.equal(extensionState({ present: true, paired: true }), "paired");
  // paired 一定 present：扩展不回话就不可能配对成功。
  assert.equal(extensionState({ present: false, paired: true }), "paired");
});

test("三态各有一句能照着做的话，不是三个形容词", () => {
  assert.match(EXTENSION_COPY.absent.text, /安装/);
  assert.match(EXTENSION_COPY.present.text, /点下面的按钮/);
  assert.match(EXTENSION_COPY.paired.text, /可以在视频页直接导入/);
  for (const state of ["absent", "present", "paired"] as const) {
    assert.ok(EXTENSION_COPY[state].label.length <= 4, "状态角标必须短到能塞进一枚药丸");
  }
});

test("VT_EXTENSION_PRESENT：装上了就是 present，它自报的 paired 也要吸收", () => {
  const plain = reduceExtensionMessage(NONE, { type: "VT_EXTENSION_PRESENT" });
  assert.deepEqual(plain?.facts, { present: true, paired: false });
  assert.equal(plain?.answered, false, "PRESENT 不是对一次配对请求的回应");

  const paired = reduceExtensionMessage(NONE, { type: "VT_EXTENSION_PRESENT", paired: true });
  assert.deepEqual(paired?.facts, { present: true, paired: true });
  // 一条**迟到**的 PRESENT 自报 paired，也算「已经连上了」：useExtensionBridge
  // 靠这个把 2 秒超时那句「扩展没有回应」撤掉。同时显示「已连接」和「没有回应」
  // 的话，用户不知道该信哪一个。
  assert.equal(paired?.ok, true, "自报 paired 的 PRESENT 没有被认成一次成功");
  assert.equal(plain?.ok, false, "没配对的 PRESENT 不该被当成配对成功");
});

test("已经连上之后再收到一条不带 paired 的 PRESENT，不许把状态打回未连接", () => {
  // 扩展重载时会重新广播 PRESENT，有一瞬间可能不带 paired。
  const next = reduceExtensionMessage(
    { present: true, paired: true },
    { type: "VT_EXTENSION_PRESENT" },
  );
  assert.deepEqual(next?.facts, { present: true, paired: true });
});

test("VT_PAIR_RESULT：成功与失败都算「回应」，超时提示要靠它清掉", () => {
  const ok = reduceExtensionMessage({ present: true, paired: false }, {
    type: "VT_PAIR_RESULT",
    ok: true,
  });
  assert.deepEqual(ok?.facts, { present: true, paired: true });
  assert.equal(ok?.answered, true);
  assert.equal(ok?.ok, true);

  const failed = reduceExtensionMessage({ present: true, paired: false }, {
    type: "VT_PAIR_RESULT",
    ok: false,
  });
  assert.deepEqual(failed?.facts, { present: true, paired: false });
  assert.equal(failed?.answered, true);
  assert.equal(failed?.ok, false);
});

test("迟到的成功：即使 PRESENT 那条从没收到，PAIR_RESULT 也要把 present 置真", () => {
  const late = reduceExtensionMessage(NONE, { type: "VT_PAIR_RESULT", ok: true });
  assert.deepEqual(late?.facts, { present: true, paired: true });
  assert.equal(late?.answered, true);
});

test("不是我们的消息一律返回 null，不影响任何状态", () => {
  for (const payload of [
    null,
    undefined,
    "VT_PAIR_RESULT",
    42,
    {},
    { type: "" },
    { type: "VT_DOUYIN_RESULT", ok: true },
    { type: "webpackHotUpdate" },
  ]) {
    assert.equal(reduceExtensionMessage(NONE, payload), null, `${String(payload)} 不该被吸收`);
  }
});

test("ok 字段缺失时当成失败，而不是当成成功", () => {
  const next = reduceExtensionMessage({ present: true, paired: false }, {
    type: "VT_PAIR_RESULT",
  });
  assert.equal(next?.ok, false);
  assert.equal(next?.facts.paired, false);
});

test("等回应的时限是 2 秒：太短会把慢一点的扩展误报成没装", () => {
  assert.equal(PAIR_TIMEOUT_MS, 2000);
});

test("书签源码：令牌进了 URL 里，但没有任何一处把它拼进 alert 或日志", () => {
  const source = bookmarkletSource("tok-en-value", "https://vt.example");
  assert.ok(source.startsWith("javascript:"));
  assert.ok(!source.includes("\n"), "javascript: URL 里不能有换行");
  assert.ok(source.includes('"tok-en-value"'), "令牌必须编进书签，否则书签用不了");
  assert.ok(source.includes("https://vt.example/api/tasks/transcript-import"));
  // 令牌只作为请求头发出。任何把它拼进用户可见文字的写法都是泄露。
  assert.ok(!/alert\([^)]*T[^a-zA-Z]/.test(source), "令牌被拼进了 alert");
  assert.ok(!source.includes("console."), "书签里不该有 console");
});
