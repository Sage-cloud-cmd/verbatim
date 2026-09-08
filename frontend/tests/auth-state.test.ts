/**
 * 钉住登录页的纯逻辑（frontend/src/auth/authState.ts）。
 *
 * 这三件事全都是「改错了不会报错」：
 *   1. `?next=` 的消毒——登录页匿名可达，这条参数完全由攻击者控制。松掉一个
 *      分支就是一个开放重定向，而页面看起来一切正常；
 *   2. 模式判定——带邀请码却停在登录页，只有手点才发现；
 *   3. 邀请码预览的第四态（网络失败）——把它当成「无效」会在离线或限流时
 *      把注册整条堵死，而这在联网的开发机上永远复现不出来。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  changePasswordIssue,
  DEFAULT_NEXT,
  IDLE_INVITE_PREVIEW,
  INVITE_INVALID_TEXT,
  inviteBlocksSubmit,
  invitePreviewText,
  PASSWORD_MISMATCH_TEXT,
  readAuthQuery,
  reduceInvitePreview,
  sanitizeNext,
  type InvitePreview,
} from "../src/auth/authState.ts";

/* ── sanitizeNext ─────────────────────────────────────────────────────── */

test("同源相对路径原样保留", () => {
  assert.equal(sanitizeNext("/tasks/abc"), "/tasks/abc");
  assert.equal(sanitizeNext("/tasks/abc?tab=notes#t=12"), "/tasks/abc?tab=notes#t=12");
  // 过渡期的 /next/* 仍然是一条合法的同源路径（服务端会 302 回正式地址）。
  assert.equal(sanitizeNext("/next/tasks/abc"), "/next/tasks/abc");
  // 单个 `/` 就是工作台本身。
  assert.equal(sanitizeNext("/"), "/");
});

test("空、缺省与非字符串一律回落到 /", () => {
  // 工作台在站点根路径，不是 /next——那条现在只是一条兼容跳转。
  assert.equal(DEFAULT_NEXT, "/");
  assert.equal(sanitizeNext(null), DEFAULT_NEXT);
  assert.equal(sanitizeNext(undefined), DEFAULT_NEXT);
  assert.equal(sanitizeNext(""), DEFAULT_NEXT);
});

test("跨站地址一个都不许放过", () => {
  for (const hostile of [
    "//evil.com", // 协议相对
    "///evil.com",
    "https://evil.com",
    "http://evil.com",
    "javascript:alert(1)", // eslint-disable-line no-script-url
    "data:text/html,<script>1</script>",
    "evil.com",
    "next", // 少了开头的斜杠就不是本站路径
  ]) {
    assert.equal(sanitizeNext(hostile), DEFAULT_NEXT, hostile);
  }
});

test("反斜杠会被规范化成斜杠，所以整串否掉", () => {
  // `/\evil.com` 在 Chrome 里等价于 `//evil.com`。
  assert.equal(sanitizeNext("/\\evil.com"), DEFAULT_NEXT);
  assert.equal(sanitizeNext("/\\\\evil.com"), DEFAULT_NEXT);
  assert.equal(sanitizeNext("/next\\..\\evil"), DEFAULT_NEXT);
});

test("控制字符会在导航前被浏览器剔掉，剔完可能变成另一个站", () => {
  // 这是老登录页 /^\/(?![\/\\])/ 漏掉的一类：它以 `/` 开头，第二个字符不是
  // `/` 也不是 `\`，正则放行；浏览器把 Tab 删掉之后得到 `//evil.com`。
  assert.equal(sanitizeNext("/\t/evil.com"), DEFAULT_NEXT);
  assert.equal(sanitizeNext("/\n/evil.com"), DEFAULT_NEXT);
  assert.equal(sanitizeNext("/\r/evil.com"), DEFAULT_NEXT);
  assert.equal(sanitizeNext(" //evil.com"), DEFAULT_NEXT);
  assert.equal(sanitizeNext("/next "), DEFAULT_NEXT);
});

/* ── readAuthQuery ────────────────────────────────────────────────────── */

test("没带参数就是登录模式、默认去处、没有邀请码", () => {
  assert.deepEqual(readAuthQuery(""), { mode: "login", next: DEFAULT_NEXT, invite: "" });
});

test("?mode= 只认 change 与 register，其余一律登录", () => {
  assert.equal(readAuthQuery("?mode=change").mode, "change");
  assert.equal(readAuthQuery("?mode=register").mode, "register");
  assert.equal(readAuthQuery("?mode=login").mode, "login");
  assert.equal(readAuthQuery("?mode=admin").mode, "login");
  assert.equal(readAuthQuery("?mode=").mode, "login");
});

test("带邀请码就是注册模式，而且盖过 ?mode=", () => {
  const withInvite = readAuthQuery("?invite=ABC123");
  assert.equal(withInvite.mode, "register");
  assert.equal(withInvite.invite, "ABC123");
  // 邀请链接被人手工加了 mode=login 也不该把人扔回登录表单。
  assert.equal(readAuthQuery("?mode=login&invite=ABC123").mode, "register");
  assert.equal(readAuthQuery("?mode=change&invite=ABC123").mode, "register");
});

test("空白邀请码不算带码", () => {
  const blank = readAuthQuery("?invite=%20%20");
  assert.equal(blank.invite, "");
  assert.equal(blank.mode, "login");
});

test("readAuthQuery 的 next 已经消毒过", () => {
  assert.equal(readAuthQuery("?next=%2Fnext%2Ftasks%2Fabc").next, "/next/tasks/abc");
  assert.equal(readAuthQuery("?next=%2F%2Fevil.com").next, DEFAULT_NEXT);
  assert.equal(readAuthQuery("?next=https%3A%2F%2Fevil.com").next, DEFAULT_NEXT);
});

/* ── 邀请码预览状态机 ─────────────────────────────────────────────────── */

test("输入码进入 checking，清空回到 none", () => {
  assert.deepEqual(IDLE_INVITE_PREVIEW, { state: "none", label: "" });
  assert.deepEqual(reduceInvitePreview(IDLE_INVITE_PREVIEW, { type: "code", code: "AB" }), {
    state: "checking",
    label: "",
  });
  assert.deepEqual(reduceInvitePreview(IDLE_INVITE_PREVIEW, { type: "code", code: "   " }), {
    state: "none",
    label: "",
  });
  assert.deepEqual(reduceInvitePreview(IDLE_INVITE_PREVIEW, { type: "code", code: "" }), {
    state: "none",
    label: "",
  });
});

test("服务端裁决落成 valid / invalid", () => {
  const checking: InvitePreview = { state: "checking", label: "" };
  assert.deepEqual(reduceInvitePreview(checking, { type: "resolved", valid: true, label: "给朋友" }), {
    state: "valid",
    label: "给朋友",
  });
  assert.deepEqual(reduceInvitePreview(checking, { type: "resolved", valid: true }), {
    state: "valid",
    label: "",
  });
  assert.deepEqual(reduceInvitePreview(checking, { type: "resolved", valid: false, label: "x" }), {
    state: "invalid",
    label: "",
  });
});

test("网络失败是自己的一态，不是「无效」", () => {
  const checking: InvitePreview = { state: "checking", label: "" };
  const failed = reduceInvitePreview(checking, { type: "failed" });
  assert.equal(failed.state, "unknown");
  assert.notEqual(failed.state, "invalid");
  // 而且这一态什么都不说，裁决权留给提交时的服务端。
  assert.equal(invitePreviewText(failed), null);
});

test("状态转移不改入参", () => {
  const current = Object.freeze({ state: "checking", label: "旧标签" }) as InvitePreview;
  const next = reduceInvitePreview(current, { type: "resolved", valid: true, label: "新标签" });
  assert.notEqual(next, current, "必须返回新对象");
  assert.deepEqual(current, { state: "checking", label: "旧标签" });
  assert.equal(next.label, "新标签");
});

test("预览文案：有效带标签、有效无标签、无效、其余不说话", () => {
  assert.equal(invitePreviewText({ state: "valid", label: "给朋友" }), "邀请码有效 · 给朋友");
  assert.equal(invitePreviewText({ state: "valid", label: "" }), "邀请码有效");
  assert.equal(invitePreviewText({ state: "invalid", label: "" }), INVITE_INVALID_TEXT);
  assert.equal(INVITE_INVALID_TEXT, "邀请码无效或已失效");
  assert.equal(invitePreviewText({ state: "none", label: "" }), null);
  assert.equal(invitePreviewText({ state: "checking", label: "" }), null);
  assert.equal(invitePreviewText({ state: "unknown", label: "" }), null);
});

test("预览永不阻塞提交", () => {
  assert.equal(inviteBlocksSubmit(), false);
});

/* ── 改密 ─────────────────────────────────────────────────────────────── */

test("两次新密码不一致要有一句话，一致则没有", () => {
  assert.equal(changePasswordIssue("abcdefghij", "abcdefghij"), null);
  assert.equal(changePasswordIssue("abcdefghij", "abcdefghik"), PASSWORD_MISMATCH_TEXT);
  assert.equal(PASSWORD_MISMATCH_TEXT, "两次输入的新密码不一致");
  // 大小写与首尾空白都是真实差异，不许「贴心地」抹平。
  assert.equal(changePasswordIssue("Abcdefghij", "abcdefghij"), PASSWORD_MISMATCH_TEXT);
  assert.equal(changePasswordIssue("abcdefghij ", "abcdefghij"), PASSWORD_MISMATCH_TEXT);
});
