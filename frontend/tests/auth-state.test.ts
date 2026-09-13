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
  ACCOUNT_HELP_TEXT,
  changePasswordIssue,
  cooldownSecondsLeft,
  DEFAULT_NEXT,
  IDLE_INVITE_PREVIEW,
  IDLE_RATE_LIMIT,
  INVITE_INVALID_TEXT,
  inviteBlocksSubmit,
  invitePreviewText,
  isAdminOnlyPath,
  loginErrorHint,
  loginLanding,
  PASSWORD_MISMATCH_TEXT,
  RATE_LIMIT_COOLDOWN_MS,
  RATE_LIMIT_MAX_COOLDOWN_MS,
  RATE_LIMIT_REPEAT_COOLDOWN_MS,
  RATE_LIMIT_REPEAT_TEXT,
  rateLimitText,
  readAuthQuery,
  reduceInvitePreview,
  reduceRateLimit,
  sanitizeNext,
  type InvitePreview,
  type RateLimitState,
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

/* ── 限流：连续 429 的升级 ───────────────────────────────────────────── */

const SERVER_429 = "尝试过于频繁，请稍后重试";

test("第一次 429：10 秒冷却，文案原样用服务端那句", () => {
  const next = reduceRateLimit(IDLE_RATE_LIMIT, { type: "limited", now: 1_000 });
  assert.equal(next.strikes, 1);
  assert.equal(next.until, 1_000 + RATE_LIMIT_COOLDOWN_MS);
  assert.equal(RATE_LIMIT_COOLDOWN_MS, 10_000);
  // 第一次不改口径：措辞权还在后端。
  assert.equal(rateLimitText(next, SERVER_429), SERVER_429);
  assert.equal(cooldownSecondsLeft(next, 1_000), 10);
});

test("第二次连续 429：冷却拉到 60 秒，文案不再承诺秒数", () => {
  const first = reduceRateLimit(IDLE_RATE_LIMIT, { type: "limited", now: 0 });
  const second = reduceRateLimit(first, { type: "limited", now: 20_000 });
  assert.equal(second.strikes, 2);
  assert.equal(second.until, 20_000 + RATE_LIMIT_REPEAT_COOLDOWN_MS);
  assert.equal(RATE_LIMIT_REPEAT_COOLDOWN_MS, 60_000);
  assert.equal(rateLimitText(second, SERVER_429), RATE_LIMIT_REPEAT_TEXT);
  assert.equal(RATE_LIMIT_REPEAT_TEXT, "登录尝试过于频繁，请几分钟后再试");
  // 服务端的窗口是 300 秒；这句话里不许再出现一个具体秒数去骗人。
  assert.ok(!/\d/.test(RATE_LIMIT_REPEAT_TEXT), "升级后的文案不该带数字");
  // 第三次继续按 60 秒，不再往上加。
  const third = reduceRateLimit(second, { type: "limited", now: 90_000 });
  assert.equal(third.strikes, 3);
  assert.equal(third.until, 90_000 + RATE_LIMIT_REPEAT_COOLDOWN_MS);
  assert.equal(rateLimitText(third, SERVER_429), RATE_LIMIT_REPEAT_TEXT);
});

test("非 429 的结局把连续计数清零", () => {
  const first = reduceRateLimit(IDLE_RATE_LIMIT, { type: "limited", now: 0 });
  const settled = reduceRateLimit(first, { type: "settled" });
  assert.deepEqual(settled, IDLE_RATE_LIMIT);
  // 清零之后再撞上 429，又是「第一次」。
  const again = reduceRateLimit(settled, { type: "limited", now: 5_000 });
  assert.equal(again.strikes, 1);
  assert.equal(again.until, 5_000 + RATE_LIMIT_COOLDOWN_MS);
});

test("已经是空状态时 settled 不制造新对象（避免白白重渲染）", () => {
  assert.equal(reduceRateLimit(IDLE_RATE_LIMIT, { type: "settled" }), IDLE_RATE_LIMIT);
});

test("服务端若给出 Retry-After 就用它，并且封顶", () => {
  const withHeader = reduceRateLimit(IDLE_RATE_LIMIT, {
    type: "limited",
    now: 0,
    retryAfterMs: 45_000,
  });
  assert.equal(withHeader.until, 45_000);
  const absurd = reduceRateLimit(IDLE_RATE_LIMIT, {
    type: "limited",
    now: 0,
    retryAfterMs: 86_400_000,
  });
  assert.equal(absurd.until, RATE_LIMIT_MAX_COOLDOWN_MS);
  // 拿不到（null / NaN / 0）就回落到按次数定的那两个值。
  for (const bogus of [null, undefined, Number.NaN, 0, -5]) {
    const fallback = reduceRateLimit(IDLE_RATE_LIMIT, {
      type: "limited",
      now: 0,
      retryAfterMs: bogus,
    });
    assert.equal(fallback.until, RATE_LIMIT_COOLDOWN_MS, String(bogus));
  }
});

test("倒数：到点就是 0，不会给出负数", () => {
  const state: RateLimitState = { strikes: 1, until: 10_000 };
  assert.equal(cooldownSecondsLeft(state, 0), 10);
  assert.equal(cooldownSecondsLeft(state, 9_100), 1);
  assert.equal(cooldownSecondsLeft(state, 10_000), 0);
  assert.equal(cooldownSecondsLeft(state, 30_000), 0);
  assert.equal(cooldownSecondsLeft(IDLE_RATE_LIMIT, 0), 0);
});

/* ── 401：给一条出路 ─────────────────────────────────────────────────── */

test("只有登录模式的 401 才跟一句引导", () => {
  assert.equal(loginErrorHint("login", 401), ACCOUNT_HELP_TEXT);
  assert.equal(loginErrorHint("login", 429), null);
  assert.equal(loginErrorHint("login", 400), null);
  assert.equal(loginErrorHint("login", null), null);
  assert.equal(loginErrorHint("register", 401), null);
  assert.equal(loginErrorHint("change", 401), null);
});

test("那句引导不泄露账号处于哪一种状态，但说得出下一步", () => {
  assert.ok(ACCOUNT_HELP_TEXT.includes("联系站长"), "必须给出一个出口");
  assert.ok(ACCOUNT_HELP_TEXT.includes("审核") && ACCOUNT_HELP_TEXT.includes("停用"));
  // 它是「可能」，不是断言——断言了就等于把服务端捂住的状态说出去。
  assert.ok(ACCOUNT_HELP_TEXT.includes("可能"));
});

/* ── 落点：角色决定去哪 ──────────────────────────────────────────────── */

test("站长专属路径认得出来，查询串与 hash 不影响判断", () => {
  assert.equal(isAdminOnlyPath("/admin"), true);
  assert.equal(isAdminOnlyPath("/admin/"), true);
  assert.equal(isAdminOnlyPath("/admin#users"), true);
  assert.equal(isAdminOnlyPath("/admin?tab=1"), true);
  // 兼容跳转前缀不在名单里：它永远不会出现在 next= 里（服务端写这个参数前
  // 先过 _canonical_next），而且前端源码不许留它的字面量。
  assert.equal(isAdminOnlyPath("/next/admin"), false);
  assert.equal(isAdminOnlyPath("/"), false);
  assert.equal(isAdminOnlyPath("/tasks/abc"), false);
  // 别把只是前缀相同的路径也算进去。
  assert.equal(isAdminOnlyPath("/administrator"), false);
  assert.equal(isAdminOnlyPath("/admin-tools"), false);
});

test("会员带 ?next=/admin 时前端自己改落点，不去撞那道门", () => {
  assert.equal(loginLanding("/admin", "user"), DEFAULT_NEXT);
  assert.equal(loginLanding("/admin#users", "user"), DEFAULT_NEXT);
  // 站长照常进后台。
  assert.equal(loginLanding("/admin", "admin"), "/admin");
  assert.equal(loginLanding("/admin#users", "admin"), "/admin#users");
  // 非后台的落点一律原样保留。
  assert.equal(loginLanding("/tasks/abc", "user"), "/tasks/abc");
  assert.equal(loginLanding("/", "user"), "/");
});

test("角色未知时不降级——那时前端并不比服务端知道得多", () => {
  assert.equal(loginLanding("/admin", null), "/admin");
  assert.equal(loginLanding("/admin", undefined), "/admin");
  assert.equal(loginLanding("/admin", ""), "/admin");
});
