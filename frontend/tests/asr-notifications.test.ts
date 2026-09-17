import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NotificationTrigger } from "../src/notifications/NotificationTrigger.ts";
import { asrEngineName, eventTask } from "../src/notifications/presentation.ts";

for (const [unread, badge] of [[0, null], [1, "1"], [99, "99"], [100, "99+"], [1200, "99+"]] as const) {
  test(`notification badge ${unread}`, () => {
    const html = renderToStaticMarkup(createElement(NotificationTrigger, { role: "admin", unread }));
    assert.ok(html.includes(`aria-label="通知，${unread} 条未读"`));
    assert.equal(html.match(/<span[^>]*>(.*?)<\/span>/)?.[1] ?? null, badge);
  });
}
for (const role of [undefined, "user", "admin"]) {
  test(`notification visibility ${role}`, () => {
    const html = renderToStaticMarkup(createElement(NotificationTrigger, { role, unread: 3 }));
    assert.equal(html.includes("<button"), Boolean(role));
  });
}
for (const [engine, source, origin, expected] of [
  ["dashscope", "upload", "", "阿里百炼 qwen-audio-3.0-asr-flash"],
  ["siliconflow", "upload", "", "Qwen/Qwen3-ASR-1.7B（OpenAI 兼容接口）"],
  ["sensevoice", "upload", "", "本地 SenseVoice"],
  ["faster-whisper", "upload", "", "本地 Whisper"],
  ["subtitle", "bilibili", "ai", "B 站 AI 字幕"],
  ["subtitle", "bilibili", "manual", "B 站人工字幕"],
  ["subtitle", "bilibili", "", "导入字幕"],
  ["subtitle", "upload", "ai", "导入字幕"],
  ["", "bilibili", "ai", ""],
  [undefined, undefined, undefined, ""],
  ["unknown", "upload", "", ""],
]) {
  test(`engine name ${engine}/${source}/${origin}`, () => {
    assert.equal(asrEngineName(engine, source, origin), expected);
  });
}
test("own task links retain the title and escape identifiers", () => {
  assert.deepEqual(eventTask({ task_id: "a/b", title: "my title" }), { title: "my title", href: "/tasks/a%2Fb" });
});

test("dynamic model names reflect the chosen API model", () => {
  assert.equal(asrEngineName("dashscope", undefined, undefined, "custom-model"), "阿里百炼 custom-model");
  assert.equal(asrEngineName("openai_compatible", undefined, undefined, "whisper-1"), "whisper-1（OpenAI 兼容接口）");
});
