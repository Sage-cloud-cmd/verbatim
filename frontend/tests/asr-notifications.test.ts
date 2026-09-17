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
    assert.equal(html.includes("<button"), role === "admin");
  });
}
for (const [engine, source, origin, expected] of [
  ["dashscope", "upload", "", "阿里百炼 qwen-audio-3.0-asr-flash"],
  ["siliconflow", "upload", "", "硅基流动 Qwen3-ASR-1.7B"],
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
test("other users never get a title or task link even if a response includes a title", () => {
  assert.deepEqual(eventTask({ own: false, task_id: "private", title: "private title" }), { title: "其他用户的任务", href: null });
});
test("own task links retain the title and escape identifiers", () => {
  assert.deepEqual(eventTask({ own: true, task_id: "a/b", title: "my title" }), { title: "my title", href: "/tasks/a%2Fb" });
});
