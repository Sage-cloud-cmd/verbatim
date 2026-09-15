/**
 * 钉住站长后台的纯逻辑（frontend/src/admin/adminState.ts）。
 *
 * 这几件事全都是「改错了不会报错，只会悄悄跑偏」：
 *   1. 可用操作矩阵——多画一个「删除账号」出来，站长会被引着走一遍破坏性流程，
 *      最后只拿到一个 403；少画一个「批准」，待审核的人就永远进不来；
 *   2. 排序——待审核不在最上面，站长每次都要自己找；
 *   3. 操作记录的动作翻译——漏一条就在页面上露出一个英文键；
 *   4. 邀请链接——指错登录页，被邀请的人会落进另一套视觉语言里。
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { AdminUser } from "../src/api/admin.ts";
import type { AuditEntry } from "../src/api/admin.ts";
import {
  bulkDeletableUsers,
  selectedBulkUsers,
  ACCOUNT_STATUS_LABEL,
  AUDIT_LABEL,
  absoluteTime,
  applyUserStatus,
  auditLabel,
  availableActions,
  countByStatus,
  expiryText,
  failureChips,
  filterAudit,
  filterUsers,
  inviteLink,
  inviteStateLabel,
  relativeTime,
  sectionFromHash,
  sortUsers,
  undoStatusFor,
  USERS_TITLE_ID,
} from "../src/admin/adminState.ts";

/* ── 造数据 ───────────────────────────────────────────────────────────── */

function user(overrides: Partial<AdminUser> & { id: string; email: string }): AdminUser {
  return {
    role: "user",
    status: "approved",
    must_change_password: false,
    retention_days: 7,
    created_at: "2026-01-01T00:00:00+00:00",
    approved_at: "2026-01-01T00:00:00+00:00",
    usage: {
      task_count: 0,
      active_count: 0,
      finished_count: 0,
      expired_count: 0,
      file_bytes: 0,
      data_bytes: 0,
      total_bytes: 0,
      next_expiry_at: null,
      last_active_at: null,
    },
    ...overrides,
  } as AdminUser;
}

const owner = user({ id: "owner", email: "owner@example.com", role: "admin" });
const other = user({ id: "admin2", email: "second@example.com", role: "admin" });
const waiting = user({ id: "u1", email: "b-pending@example.com", status: "pending" });
const active = user({ id: "u2", email: "a-approved@example.com", status: "approved" });
const stopped = user({ id: "u3", email: "c-disabled@example.com", status: "disabled" });
const refused = user({ id: "u4", email: "d-rejected@example.com", status: "rejected" });

/* ── 排序 ─────────────────────────────────────────────────────────────── */

test("列表顺序是 待审核 → 已启用 → 已停用 → 已拒绝", () => {
  const sorted = sortUsers([refused, stopped, active, waiting]).map((row) => row.id);
  assert.deepEqual(sorted, ["u1", "u2", "u3", "u4"]);
});

test("同一档内按邮箱排，而不是按插入顺序", () => {
  const z = user({ id: "z", email: "z@example.com" });
  const a = user({ id: "a", email: "a@example.com" });
  assert.deepEqual(sortUsers([z, a]).map((row) => row.id), ["a", "z"]);
});

test("排序不修改传进来的数组", () => {
  const input = [refused, waiting];
  sortUsers(input);
  assert.deepEqual(input.map((row) => row.id), ["u4", "u1"]);
});

/* ── 筛选 ─────────────────────────────────────────────────────────────── */

test("状态筛选只留下那一档", () => {
  const rows = filterUsers([waiting, active, stopped, refused], "pending", "");
  assert.deepEqual(rows.map((row) => row.id), ["u1"]);
});

test("搜索是大小写不敏感的邮箱子串", () => {
  const rows = filterUsers([waiting, active], "all", "A-APPROVED");
  assert.deepEqual(rows.map((row) => row.id), ["u2"]);
});

test("搜索词首尾空白不影响结果，空串等于不筛", () => {
  assert.equal(filterUsers([waiting, active], "all", "  ").length, 2);
  assert.equal(filterUsers([waiting, active], "all", "  b-pending  ").length, 1);
});

test("筛选之后仍然保持那套顺序", () => {
  const rows = filterUsers([refused, waiting, active, stopped], "all", "example.com");
  assert.deepEqual(rows.map((row) => row.id), ["u1", "u2", "u3", "u4"]);
});

test("按状态计数", () => {
  const all = [waiting, active, stopped, refused, owner];
  assert.equal(countByStatus(all, "pending"), 1);
  assert.equal(countByStatus(all, "approved"), 2);
  assert.equal(countByStatus(all, "rejected"), 1);
});

/* ── 可用操作矩阵 ─────────────────────────────────────────────────────── */

test("待审核的人只给批准 / 拒绝，不给停用", () => {
  const can = availableActions(waiting, owner.id);
  assert.equal(can.approve, true);
  assert.equal(can.reject, true);
  assert.equal(can.disable, false);
  assert.equal(can.enable, false);
});

test("已启用的人给停用，不给批准", () => {
  const can = availableActions(active, owner.id);
  assert.equal(can.disable, true);
  assert.equal(can.approve, false);
});

test("已停用与已拒绝都能恢复启用", () => {
  assert.equal(availableActions(stopped, owner.id).enable, true);
  assert.equal(availableActions(refused, owner.id).enable, true);
});

test("不给自己停用、强制下线、删除——服务端对这三件事分别是 400/自杀/400", () => {
  const can = availableActions(owner, owner.id);
  assert.equal(can.disable, false);
  assert.equal(can.revokeSessions, false);
  assert.equal(can.remove, false);
  // 自己走修改密码，避免重置后丢失当前会话。
  assert.equal(can.resetPassword, false);
});

test("其他管理员：不能删、不能重置密码，但可以强制下线", () => {
  const can = availableActions(other, owner.id);
  assert.equal(can.remove, false, "服务端 403：不能删除其他管理员账号");
  assert.equal(can.resetPassword, false, "服务端 403：不能重置其他管理员密码");
  assert.equal(can.revokeSessions, true);
});

test("普通会员：删除与重置密码都给", () => {
  const can = availableActions(active, owner.id);
  assert.equal(can.remove, true);
  assert.equal(can.resetPassword, true);
});

test("还不知道自己是谁时，一条「针对自己」的保护都不能少", () => {
  // currentUserId 为 null（/api/me 还没回来）时，本人保护无从判断，
  // 此时把删除画出来是可以接受的——服务端仍然会拒绝——但不能把它当成
  // 「本人」而放开停用自己。这里钉住当前行为，改动必须是有意的。
  const can = availableActions(active, null);
  assert.equal(can.disable, true);
  assert.equal(can.remove, true);
});

test("保存期限与清理对任何账号都开放", () => {
  for (const row of [owner, other, waiting, active, stopped, refused]) {
    const can = availableActions(row, owner.id);
    assert.equal(can.retention, true);
    assert.equal(can.cleanup, true);
  }
});

/* ── 时间 ─────────────────────────────────────────────────────────────── */

const NOW = new Date("2026-09-07T12:00:00Z");

test("相对时间的五个档位", () => {
  assert.equal(relativeTime("2026-09-07T11:59:30Z", NOW), "刚刚");
  assert.equal(relativeTime("2026-09-07T11:30:00Z", NOW), "30 分钟前");
  assert.equal(relativeTime("2026-09-07T06:00:00Z", NOW), "6 小时前");
  assert.equal(relativeTime("2026-09-06T11:00:00Z", NOW), "昨天");
  assert.equal(relativeTime("2026-09-02T12:00:00Z", NOW), "5 天前");
});

test("超过 30 天回落到具体日期", () => {
  assert.match(relativeTime("2026-01-02T12:00:00Z", NOW), /^2026-01-0[23] \d\d:\d\d$/);
});

test("空值走 fallback，而不是渲染出 Invalid Date", () => {
  assert.equal(relativeTime(null, NOW), "从未");
  assert.equal(relativeTime(undefined, NOW), "从未");
  assert.equal(relativeTime("", NOW), "从未");
  assert.equal(relativeTime("不是时间", NOW), "从未");
  assert.equal(relativeTime(null, NOW, "没有心跳记录"), "没有心跳记录");
});

test("不带时区的历史数据按 UTC 补齐，不会整体差 8 小时", () => {
  // 同一个瞬间的两种写法必须得到同一个相对时间。
  assert.equal(relativeTime("2026-09-07T11:30:00", NOW), relativeTime("2026-09-07T11:30:00Z", NOW));
});

test("完整时间用于 title，空值给空串", () => {
  assert.match(absoluteTime("2026-09-07T11:30:00Z"), /^2026-09-0[78] \d\d:\d\d$/);
  assert.equal(absoluteTime(null), "");
});

test("邀请码到期文案", () => {
  assert.equal(expiryText(null), "不过期");
  assert.equal(expiryText("2020-01-01T00:00:00Z"), "已过期");
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  assert.equal(expiryText(soon), "3 天后到期");
});

/* ── 邀请码 ───────────────────────────────────────────────────────────── */

test("邀请链接落在登录页，并且转义邀请码", () => {
  assert.equal(
    inviteLink("https://example.com", "a b/c"),
    "https://example.com/login?invite=a%20b%2Fc",
  );
  // 不能生成 `/next/login?invite=`：那条只是 302 兼容跳转，发出去的链接白多一跳。
  assert.ok(inviteLink("https://example.com", "x").startsWith("https://example.com/login?"));
});

test("邀请码状态翻译，认不出来的原样透出", () => {
  assert.equal(inviteStateLabel({ state: "active" }), "可用");
  assert.equal(inviteStateLabel({ state: "used_up" }), "已用完");
  assert.equal(inviteStateLabel({ state: "expired" }), "已过期");
  assert.equal(inviteStateLabel({ state: "weird" }), "weird");
});

/* ── 操作记录 ─────────────────────────────────────────────────────────── */

test("后端会写的每一个 action 键都有中文", () => {
  for (const action of [
    "user.approved", "user.rejected", "user.disabled", "user.delete",
    "user.reset_password", "user.revoke_sessions", "user.retention", "user.cleanup",
    "registration.update", "invite.create", "invite.revoke",
    "shared_ai.update", "shared_ai.clear",
  ]) {
    assert.ok(AUDIT_LABEL[action], `${action} 没有中文`);
    assert.notEqual(auditLabel({ action }), action);
  }
});

test("没见过的 action 原样透出，不渲染 undefined", () => {
  assert.equal(auditLabel({ action: "user.teleport" }), "user.teleport");
});

/* ── 概览 ─────────────────────────────────────────────────────────────── */

test("失败芯片只留有失败的，按次数从多到少", () => {
  const chips = failureChips({ upload: 2, bilibili: 5, youtube: 0 });
  assert.deepEqual(chips.map((chip) => chip.source), ["bilibili", "upload"]);
  assert.equal(chips[0]?.label, "B 站");
});

test("没有失败时给空数组，null 也不炸", () => {
  assert.deepEqual(failureChips({}), []);
  assert.deepEqual(failureChips(null), []);
  assert.deepEqual(failureChips(undefined), []);
});

/* ── 分区路由 ─────────────────────────────────────────────────────────── */

test("hash 认得出五个分区，认不出的回运行概览", () => {
  assert.equal(sectionFromHash("#users"), "users");
  assert.equal(sectionFromHash("#shared-ai"), "shared-ai");
  assert.equal(sectionFromHash("#audit"), "audit");
  assert.equal(sectionFromHash("#access"), "access");
  assert.equal(sectionFromHash(""), "overview");
  assert.equal(sectionFromHash("#"), "overview");
  assert.equal(sectionFromHash("#nope"), "overview");
});

/* ── 文案表 ───────────────────────────────────────────────────────────── */

test("四个账号状态各有一句中文，互不重复", () => {
  const labels = Object.values(ACCOUNT_STATUS_LABEL);
  assert.equal(labels.length, 4);
  assert.equal(new Set(labels).size, 4);
});

/* ── 乐观更新 ─────────────────────────────────────────────────────────── */

test("换掉一行的状态，返回新数组且不动原数组", () => {
  const before = [
    user({ id: "a", email: "a@example.test", status: "pending" }),
    user({ id: "b", email: "b@example.test", status: "approved" }),
  ];
  const after = applyUserStatus(before, "a", "approved");
  assert.notEqual(after, before, "必须是新数组，否则 setQueryData 不会触发重渲染");
  assert.equal(before[0]!.status, "pending", "原数组不许被改");
  assert.equal(after[0]!.status, "approved");
  // 没被点到的那一行连对象引用都不该换（React 才能跳过它）。
  assert.equal(after[1], before[1]);
});

test("换的是 id 对上的那一行，认不出 id 就整份原样返回", () => {
  const before = [user({ id: "a", email: "a@example.test", status: "pending" })];
  const after = applyUserStatus(before, "nope", "approved");
  assert.deepEqual(after, before);
  assert.equal(after[0]!.status, "pending");
});

/* ── 撤销 ─────────────────────────────────────────────────────────────── */

test("能撤的只有服务端接得住的那三个状态", () => {
  // 停用之前是已启用 → 撤销回已启用。
  assert.equal(undoStatusFor("approved"), "approved");
  // 恢复启用之前是已停用 / 已拒绝 → 撤销回去。
  assert.equal(undoStatusFor("disabled"), "disabled");
  assert.equal(undoStatusFor("rejected"), "rejected");
});

test("待审核撤不回去——服务端只接受 approved/rejected/disabled", () => {
  // 所以批准与拒绝这两步不许画「撤销」：那颗按钮点下去必然 400。
  assert.equal(undoStatusFor("pending"), null);
  assert.equal(undoStatusFor(""), null);
  assert.equal(undoStatusFor("unknown-status"), null);
});

/* ── 操作记录筛选 ─────────────────────────────────────────────────────── */

function entry(overrides: Partial<AuditEntry> & { id: string }): AuditEntry {
  return {
    actor_id: "owner",
    actor_email: "owner@example.test",
    action: "user.approved",
    target_id: null,
    target_email: null,
    detail: "批准账号，可以正常使用",
    created_at: "2026-01-01T00:00:00+00:00",
    ...overrides,
  };
}

const AUDIT_ROWS: AuditEntry[] = [
  entry({ id: "1", action: "user.approved", target_email: "member-a@example.test" }),
  // 邮箱大小写按用户输入原样存着（服务端不改写显示用的地址），
  // 所以筛选必须两边都转小写——只转筛选词，这一条就漏了。
  entry({ id: "2", action: "user.disabled", target_email: "Member-B@Example.test" }),
  entry({
    id: "3",
    action: "invite.create",
    actor_email: "second-admin@example.test",
    target_email: null,
    detail: "创建邀请码「给 member-a 的」，可用 1 次",
  }),
];

test("空筛选词等于不筛，并且给的是一份新数组", () => {
  const all = filterAudit(AUDIT_ROWS, "");
  assert.deepEqual(all, AUDIT_ROWS);
  assert.notEqual(all, AUDIT_ROWS);
  assert.deepEqual(filterAudit(AUDIT_ROWS, "   "), AUDIT_ROWS);
});

test("按邮箱筛：操作者与对象都算", () => {
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "member-b").map((row) => row.id),
    ["2"],
  );
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "second-admin").map((row) => row.id),
    ["3"],
  );
  // owner 是前两条的操作者。
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "owner@").map((row) => row.id),
    ["1", "2"],
  );
});

test("按动作筛：中文名与原始键都认", () => {
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "停用").map((row) => row.id),
    ["2"],
  );
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "user.approved").map((row) => row.id),
    ["1"],
  );
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "邀请").map((row) => row.id),
    ["3"],
  );
});

test("大小写不敏感，且摘要不参与匹配", () => {
  // 筛选词大写：needle 要转小写。
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "MEMBER-A").map((row) => row.id),
    ["1"],
    "筛选词的大小写不该影响结果",
  );
  // 字段大写（库里存的就是 Member-B@Example.test）：字段也要转小写。
  assert.deepEqual(
    filterAudit(AUDIT_ROWS, "member-b").map((row) => row.id),
    ["2"],
    "被筛字段的大小写不该影响结果",
  );
  // 第 3 条的摘要里出现了 member-a，但它不是这条记录的对象——
  // 摘要参与匹配的话「筛 member-a」就会把不相干的记录也捞出来。
  assert.equal(
    filterAudit(AUDIT_ROWS, "member-a").length,
    1,
    "detail 不许参与匹配",
  );
});

test("筛不到就是空列表，不是回落成全部", () => {
  assert.deepEqual(filterAudit(AUDIT_ROWS, "nobody@example.test"), []);
});

/* ── 焦点锚点 ─────────────────────────────────────────────────────────── */

test("账号管理标题的 id 是个常量，两处引用不会漂移", () => {
  assert.equal(USERS_TITLE_ID, "admin-users-title");
});

test("批量选择排除管理员、自己、活跃任务和未知状态", () => {
  const busy = user({id: "busy", usage: {...active.usage, active_count: 1}});
  assert.deepEqual(bulkDeletableUsers([owner, other, waiting, active, busy, user({status: "unknown"})], active.id).map(row => row.id), [waiting.id]);
});
test("刷新改变账号状态或筛掉账号后不再参与批量删除", () => {
  const selection = {[waiting.id]: "pending", [active.id]: "approved"};
  assert.deepEqual(selectedBulkUsers([{...waiting, status: "approved"}, active], selection, owner.id).map(row => row.id), [active.id]);
  assert.deepEqual(selectedBulkUsers([waiting], selection, owner.id).map(row => row.id), [waiting.id]);
});
