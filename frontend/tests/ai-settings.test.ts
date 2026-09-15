/**
 * 钉住 AI 设置的输入清洗与校验（frontend/src/dialogs/aiSettings.ts）。
 *
 * `normalizeBase` 与 `cleanKey` 是从老 `static/ai-settings.js` 逐条搬过来的。
 * **它们必须与老实现同解**：同一个用户在旧页面填过一次、在新弹窗再填一次，
 * 两边算出来的 base_url 要是同一个字符串，否则「明明没改地址，保存之后请求
 * 却发去了别处」——而 key 是对的，于是错误信息会指向完全无关的方向。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BAD_BASE_MESSAGE,
  EMPTY_KEY_MESSAGE,
  cleanKey,
  draftFingerprint,
  normalizeBase,
  personalStatusLine,
  requestPreview,
  streamCheckLine,
  testSuccessLine,
  validateDraft,
  validateForTest,
} from "../src/dialogs/aiSettings.ts";

/* ── cleanKey ─────────────────────────────────────────────────────────── */

test("cleanKey：剥掉 Bearer 前缀（大小写都算）", () => {
  assert.equal(cleanKey("Bearer sk-abc"), "sk-abc");
  assert.equal(cleanKey("bearer   sk-abc"), "sk-abc");
  assert.equal(cleanKey("BEARER\tsk-abc"), "sk-abc");
});

test("cleanKey：剥掉全部空白，包括中间那些", () => {
  // 从 PDF 或聊天窗口复制过来的 key 常常带着换行和空格。
  assert.equal(cleanKey("  sk-ab\n cd  "), "sk-abcd");
  assert.equal(cleanKey(""), "");
  assert.equal(cleanKey("   "), "");
});

/* ── normalizeBase ────────────────────────────────────────────────────── */

test("normalizeBase：裸域名补 https:// 与 /v1", () => {
  assert.equal(normalizeBase("api.deepseek.com"), "https://api.deepseek.com/v1");
  assert.equal(normalizeBase("api.deepseek.com/"), "https://api.deepseek.com/v1");
});

test("normalizeBase：写了路径的一律尊重原样，不再补 /v1", () => {
  assert.equal(normalizeBase("https://x.example.com/openai"), "https://x.example.com/openai");
  assert.equal(normalizeBase("https://x.example.com/v1/"), "https://x.example.com/v1");
});

test("normalizeBase：剥掉误粘的 /chat/completions，且不会反过来补出 /v1", () => {
  assert.equal(
    normalizeBase("https://api.deepseek.com/v1/chat/completions"),
    "https://api.deepseek.com/v1",
  );
  // 根路径 + 误粘的完整路径：剥完变成根，才轮到补 /v1。
  assert.equal(normalizeBase("https://x.test/chat/completions"), "https://x.test/v1");
});

test("normalizeBase：空串仍是空串（留空 = 用服务端默认）", () => {
  assert.equal(normalizeBase(""), "");
  assert.equal(normalizeBase("   "), "");
});

test("normalizeBase：明显不是地址的输入不猜，交给校验拦", () => {
  assert.equal(normalizeBase("我的模型"), "我的模型");
  assert.equal(validateDraft({ base: "我的模型", model: "", key: "sk-x" }, false), BAD_BASE_MESSAGE);
});

test("requestPreview：把最终会请求的完整地址亮出来，空地址不显示", () => {
  assert.equal(
    requestPreview("api.deepseek.com"),
    "实际请求：https://api.deepseek.com/v1/chat/completions",
  );
  assert.equal(requestPreview(""), "");
});

/* ── 校验 ─────────────────────────────────────────────────────────────── */

test("校验：一把密钥都没有时，空 Key 的文案与老弹窗逐字一致", () => {
  assert.equal(validateDraft({ base: "", model: "", key: "" }, false), EMPTY_KEY_MESSAGE);
  assert.equal(validateDraft({ base: "", model: "", key: "  " }, false), EMPTY_KEY_MESSAGE);
});

test("校验：已经存过密钥时留空 = 不改，不该再报「Key 为空」", () => {
  // 这是新弹窗与老弹窗唯一的行为差异：密钥只写不回显，
  // 「输入框是空的」不再等于「没有密钥」。
  assert.equal(validateDraft({ base: "https://x.test/v1", model: "m", key: "" }, true), null);
});

test("校验：非 http(s) 地址被拦下，文案与老弹窗一致", () => {
  assert.equal(
    validateDraft({ base: "ftp://x.test/v1", model: "", key: "sk-x" }, false),
    BAD_BASE_MESSAGE,
  );
});

test("测试连接的校验不要求先有 Key：没有个人配置时它测的是站长共享 AI", () => {
  assert.equal(validateForTest({ base: "", model: "", key: "" }), null);
  assert.equal(validateForTest({ base: "ftp://x.test", model: "", key: "" }), BAD_BASE_MESSAGE);
});

/* ── 未保存指纹 ───────────────────────────────────────────────────────── */

test("指纹：清洗之后再比，多打一个空格不算修改", () => {
  const a = draftFingerprint({ base: "api.deepseek.com", model: "m", key: "sk-x" });
  const b = draftFingerprint({ base: "https://api.deepseek.com/v1 ", model: " m ", key: " sk-x " });
  assert.equal(a, b);
});

test("指纹：真的改了地址就必须不同，否则关闭时不会提示未保存", () => {
  const a = draftFingerprint({ base: "https://a.test/v1", model: "m", key: "" });
  const b = draftFingerprint({ base: "https://b.test/v1", model: "m", key: "" });
  assert.notEqual(a, b);
});

/* ── 状态行 ───────────────────────────────────────────────────────────── */

test("状态行：没有个人配置且站长开了共享 → 说清楚现在在用谁的额度", () => {
  const line = personalStatusLine(
    { has_key: false, model: "", base_url: "" },
    { enabled: true, model: "deepseek-chat" },
  );
  assert.match(line, /正在自动使用站长共享 AI（deepseek-chat）/);
});

test("状态行：站长没开共享 → 说明必须自己填，而不是含糊地说「未配置」", () => {
  const line = personalStatusLine({ has_key: false, model: "", base_url: "" }, null);
  assert.match(line, /站长尚未提供共享 AI/);
});

test("状态行：有个人配置就报出模型与地址，缺省值也说得出名字", () => {
  assert.match(
    personalStatusLine({ has_key: true, model: "m", base_url: "https://x.test/v1" }, null),
    /正在使用个人 AI（m @ https:\/\/x\.test\/v1）/,
  );
  assert.match(
    personalStatusLine({ has_key: true, model: "", base_url: "" }, null),
    /默认模型 @ 默认地址/,
  );
});

test("测试成功那一行：共享与个人分开说，延迟保留一位小数", () => {
  assert.match(
    testSuccessLine({ model: "m", latency_ms: 1234, shared: false }),
    /连接正常：m（1\.2 秒）/,
  );
  assert.match(
    testSuccessLine({ model: "m", latency_ms: 800, shared: true }),
    /共享 AI 连接正常：m（0\.8 秒）/,
  );
});

/* ── streamCheckLine：「连得上」不等于「能用」 ─────────────────────────── */

test("streamCheckLine：长文写不完时必须说出来，并给出断在哪里", () => {
  const line = streamCheckLine({
    stream_ok: false,
    stream_chars: 2400,
    stream_detail: "上游在第 2400 字符处中断：protocol_error",
  });
  assert.match(line, /长文生成不可用/);
  assert.match(line, /2400/);
  // 必须点出「AI 笔记会被截断」，否则站长看到「连接正常」就以为没事了。
  assert.match(line, /AI 笔记/);
});

test("streamCheckLine：通过时说清一次能连续输出多少字符", () => {
  assert.match(streamCheckLine({ stream_ok: true, stream_chars: 900 }), /长文生成正常.*900/);
});

test("streamCheckLine：服务端没测过就不说话，不假装测过", () => {
  assert.equal(streamCheckLine({}), "");
});

test("testSuccessLine：长文自检的结论跟在连通性后面，各占一行", () => {
  const line = testSuccessLine({
    model: "m",
    latency_ms: 1000,
    shared: true,
    stream_ok: false,
    stream_chars: 300,
    stream_detail: "上游在第 300 字符处中断：protocol_error",
  });
  const [head, tail] = line.split("\n");
  assert.match(head, /共享 AI 连接正常/);
  assert.match(tail, /长文生成不可用/);
});
