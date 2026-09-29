/**
 * 钉住「连接 AI 工具」的纯逻辑（frontend/src/dialogs/mcpState.ts）。
 *
 * 要防的是两件事：
 *   · 接入写法错了，用户照着复制下去就连不上（地址、请求头、Claude Code 命令）；
 *   · 没生成令牌时把 `undefined`、空串之类拼进命令，而不是明确的占位符。
 *
 * 跑法：node --test frontend/tests/*.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  TOKEN_NAME_MAX,
  TOKEN_PLACEHOLDER,
  authorizationHeader,
  bearerValue,
  canCreateToken,
  claudeCodeCommand,
  mcpEndpoint,
  tokenTimeText,
} from "../src/dialogs/mcpState.ts";

test("the endpoint is the site origin plus /mcp, without a trailing slash", () => {
  assert.equal(mcpEndpoint("https://vt.0798520.xyz"), "https://vt.0798520.xyz/mcp");
  assert.equal(mcpEndpoint("https://vt.0798520.xyz/"), "https://vt.0798520.xyz/mcp");
});

test("the header and the Claude Code command carry the token, or a visible placeholder", () => {
  assert.equal(authorizationHeader("vtm_abc"), "Authorization: Bearer vtm_abc");
  assert.equal(bearerValue("vtm_abc"), "Bearer vtm_abc");
  assert.equal(bearerValue(""), `Bearer ${TOKEN_PLACEHOLDER}`);
  for (const missing of [null, undefined, ""]) {
    assert.equal(authorizationHeader(missing), `Authorization: Bearer ${TOKEN_PLACEHOLDER}`);
  }
  assert.equal(
    claudeCodeCommand("https://vt.test/mcp", "vtm_abc"),
    'claude mcp add --transport http vt https://vt.test/mcp --header "Authorization: Bearer vtm_abc"',
  );
  assert.ok(claudeCodeCommand("https://vt.test/mcp", null).includes(TOKEN_PLACEHOLDER));
});

test("a token can be created only below the limit and with a usable name", () => {
  assert.equal(canCreateToken(0, 5, "DeepTutor"), true);
  assert.equal(canCreateToken(5, 5, "DeepTutor"), false);
  assert.equal(canCreateToken(0, 5, "   "), false);
  assert.equal(canCreateToken(0, 5, "x".repeat(TOKEN_NAME_MAX)), true);
  assert.equal(canCreateToken(0, 5, "x".repeat(TOKEN_NAME_MAX + 1)), false);
});

test("an unused token says so instead of showing an empty time", () => {
  assert.equal(tokenTimeText(null), "从未使用");
  assert.equal(tokenTimeText("not a date"), "时间未知");
  assert.match(tokenTimeText("2026-09-29T08:30:00+00:00"), /2026/);
});
