/**
 * 一处内容只留一个时间戳。
 *
 * 线上实测：模型会把一条结论的全部证据并排列出来（`…痛点 [00:00] [00:18]。`），
 * 读者看不出该点哪一个——时间戳在笔记里只有一个用途：跳到这条内容开始的地方。
 * 提示词已经要求只标一个，但已经生成好的笔记不会自己变，所以渲染这边也要收。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseBlocks, type InlineToken } from "../src/chat/markdown.ts";
import { collapseCitations } from "../src/notes/noteCitations.ts";

function inlineOf(markdown: string): InlineToken[] {
  const block = parseBlocks(markdown)[0];
  assert.ok(block && block.kind === "para", "用例要的是一个普通段落");
  return block.lines[0] as InlineToken[];
}

function times(tokens: readonly InlineToken[]): number[] {
  return tokens.flatMap((token) =>
    token.kind === "time" ? [token.start] : token.kind === "strong" ? times(token.tokens) : [],
  );
}

test("连续的一串时间戳只留最前面那个", () => {
  const tokens = collapseCitations(inlineOf("跨会话认知丢失 [00:00] [00:18]。"));
  assert.deepEqual(times(tokens), [0]);
});

test("三个连排也只留一个", () => {
  const tokens = collapseCitations(inlineOf("自动更新维护 [00:54] [01:19] [01:22]。"));
  assert.deepEqual(times(tokens), [54]);
});

test("隔着文字的两个时间戳是两条线索，一个都不动", () => {
  const tokens = collapseCitations(inlineOf("先说痛点 [00:06]，再说做法 [02:57]。"));
  assert.deepEqual(times(tokens), [6, 177]);
});

test("正文一个字都不能少", () => {
  const tokens = collapseCitations(inlineOf("缺失全局认知时要重新搜索 [00:39] [00:43]；项目越复杂越容易遗漏 [00:48]。"));
  const text = tokens.map((token) => (token.kind === "text" ? token.text : "")).join("");
  assert.match(text, /缺失全局认知时要重新搜索/);
  assert.match(text, /项目越复杂越容易遗漏/);
  assert.deepEqual(times(tokens), [39, 48]);
});

test("加粗里的时间戳同样只留一个", () => {
  const tokens = collapseCitations(inlineOf("**会话隔离 [00:18] [00:21]**：每次新建会话。"));
  assert.deepEqual(times(tokens), [18]);
});
