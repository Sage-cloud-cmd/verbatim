/**
 * 站长后台的纯逻辑：排序、筛选、可用操作矩阵、以及几条短文案。
 *
 * 全部是纯函数，理由和登录页的 authState.ts 一样——这里的每一条判定都属于
 * 「改错了不会报错，只会悄悄让某个按钮出现在不该出现的地方」：
 *   · 「删除账号」多出现在一个管理员身上，点下去只会拿到 403，
 *     但用户已经被引导着走了一遍破坏性流程；
 *   · 「停用」出现在自己身上，点下去是 400，而站长以为自己刚刚把自己停用了。
 * 服务端仍然是唯一裁决者（见 api/routes/admin.py 的四处 400/403），
 * 这里只负责**不要把不可能的操作画出来**。
 *
 * 跑法：node --test frontend/tests/admin-state.test.ts
 */
import type { AccountStatus, AdminUser, AuditEntry, InviteRecord } from "../api/admin";

/* ── 账号状态 ─────────────────────────────────────────────────────────── */

export const ACCOUNT_STATUSES: readonly AccountStatus[] = [
  "pending",
  "approved",
  "disabled",
  "rejected",
] as const;

export const ACCOUNT_STATUS_LABEL: Record<AccountStatus, string> = {
  pending: "待审核",
  approved: "已启用",
  disabled: "已停用",
  rejected: "已拒绝",
};

/**
 * 列表顺序：待审核 → 已启用 → 已停用 → 已拒绝，同一档内按邮箱。
 * 与老后台一致——站长打开这一页的第一目的是处理申请，它必须在最上面。
 */
const STATUS_ORDER: Record<string, number> = {
  pending: 0,
  approved: 1,
  disabled: 2,
  rejected: 3,
};

export function accountStatusOf(user: { status: string }): AccountStatus | null {
  return (ACCOUNT_STATUSES as readonly string[]).includes(user.status)
    ? (user.status as AccountStatus)
    : null;
}

export function sortUsers(users: readonly AdminUser[]): AdminUser[] {
  return [...users].sort(
    (a, b) =>
      (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) ||
      a.email.localeCompare(b.email),
  );
}

/* ── 筛选 ─────────────────────────────────────────────────────────────── */

export type UserFilter = "all" | AccountStatus;

export const USER_FILTERS: ReadonlyArray<{ value: UserFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待审核" },
  { value: "approved", label: "已启用" },
  { value: "disabled", label: "已停用" },
  { value: "rejected", label: "已拒绝" },
];

/** 邮箱搜索：大小写不敏感的子串匹配，空串等于不筛。 */
export function filterUsers(
  users: readonly AdminUser[],
  filter: UserFilter,
  search: string,
): AdminUser[] {
  const needle = search.trim().toLowerCase();
  return sortUsers(users).filter((user) => {
    if (filter !== "all" && user.status !== filter) return false;
    if (!needle) return true;
    return user.email.toLowerCase().includes(needle);
  });
}

export function countByStatus(
  users: readonly AdminUser[],
  status: AccountStatus,
): number {
  return users.reduce((total, user) => (user.status === status ? total + 1 : total), 0);
}

/* ── 可用操作矩阵 ─────────────────────────────────────────────────────── */

export interface AccountActions {
  /** 批准一个待审核的申请。 */
  approve: boolean;
  /** 拒绝一个待审核的申请。 */
  reject: boolean;
  /** 停用一个已启用的账号。后端拒绝停用当前登录的管理员（400）。 */
  disable: boolean;
  /** 把已停用 / 已拒绝的账号恢复成已启用。 */
  enable: boolean;
  retention: boolean;
  cleanup: boolean;
  /** 自己使用修改密码；其他管理员不允许重置。 */
  resetPassword: boolean;
  /** 对自己下线等于把自己踢出去，不提供。 */
  revokeSessions: boolean;
  /** 后端拒绝删除自己（400）与其他管理员（403）。 */
  remove: boolean;
}

export function availableActions(user: AdminUser, currentUserId: string | null): AccountActions {
  const isSelf = currentUserId !== null && user.id === currentUserId;
  const isAdmin = user.role === "admin";
  return {
    approve: user.status === "pending",
    reject: user.status === "pending",
    disable: user.status === "approved" && !isSelf,
    enable: user.status === "disabled" || user.status === "rejected",
    retention: true,
    cleanup: true,
    resetPassword: !isAdmin && !isSelf,
    revokeSessions: !isSelf,
    remove: !isSelf && !isAdmin,
  };
}

/* ── 乐观更新与撤销 ───────────────────────────────────────────────────── */

/**
 * 把一个账号的状态就地换掉，返回**新数组**（TanStack Query 的缓存必须是新引用
 * 才会重渲染）。列表本身不排序——排序留给渲染时的 `filterUsers`，
 * 这样这支函数可以在 setQueryData 里直接用，也能单测。
 */
export function applyUserStatus(
  users: readonly AdminUser[],
  userId: string,
  status: AccountStatus,
): AdminUser[] {
  return users.map((user) => (user.id === userId ? { ...user, status } : user));
}

/**
 * 「撤销」要把状态改回哪一个；`null` = 这一步撤不回去，不许画那颗按钮。
 *
 * 服务端 `PATCH /api/admin/users/{id}/status` 只接受 approved / rejected / disabled
 * （见 api/routes/admin.py 的 `if payload.status not in {...}`），**待审核改不回去**。
 * 所以从待审核出发的两步（批准 / 拒绝）没有撤销：给一颗点下去必然 400 的
 * 「撤销」，比不给更糟——它承诺了一件做不到的事。
 *
 * 能撤的是另外两步：
 *   停用（已启用 → 已停用）    撤销 → 已启用
 *   恢复启用（已停用/已拒绝 → 已启用） 撤销 → 已停用 / 已拒绝
 */
export function undoStatusFor(previous: string): AccountStatus | null {
  return previous === "approved" || previous === "rejected" || previous === "disabled"
    ? previous
    : null;
}

/* ── 时间与数字 ───────────────────────────────────────────────────────── */

function parseTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  // 后端写的是 ISO，但历史数据里有不带时区的；按 UTC 补齐，避免整体差 8 小时。
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** 「刚刚」「12 分钟前」「3 小时前」「昨天」「5 天前」「2026-08-11」。 */
export function relativeTime(
  value: string | null | undefined,
  now: Date = new Date(),
  fallback = "从未",
): string {
  const date = parseTime(value);
  if (!date) return fallback;
  const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (seconds < 0) return "刚刚";
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} 小时前`;
  const days = Math.floor(seconds / 86_400);
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  return absoluteTime(value);
}

/** 完整时间，用于 title 属性与到期日。相对时间是给「扫一眼」的，这一支是给对账的。 */
export function absoluteTime(value: string | null | undefined): string {
  const date = parseTime(value);
  if (!date) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** 「还有 6 天到期」「今天到期」「已过期」。 */
export function expiryText(value: string | null | undefined): string {
  if (!value) return "不过期";
  const date = parseTime(value);
  if (!date) return "不过期";
  const days = Math.ceil((date.getTime() - Date.now()) / 86_400_000);
  if (days < 0) return "已过期";
  if (days === 0) return "今天到期";
  return `${days} 天后到期`;
}

/* ── 邀请码 ───────────────────────────────────────────────────────────── */

export const INVITE_STATE_LABEL: Record<string, string> = {
  active: "可用",
  used_up: "已用完",
  expired: "已过期",
};

export function inviteStateLabel(invite: Pick<InviteRecord, "state">): string {
  return INVITE_STATE_LABEL[invite.state] ?? invite.state;
}

/**
 * 可以直接发出去的链接。
 *
 * 落在登录页 `/login?invite=`——那里读的就是这个 `invite` 参数
 * （见 auth/authState.ts 的 readAuthQuery），点进来直接是注册态。
 */
export function inviteLink(origin: string, code: string): string {
  return `${origin}/login?invite=${encodeURIComponent(code)}`;
}

/* ── 操作记录 ─────────────────────────────────────────────────────────── */

/**
 * 后端写进 admin_audit_log 的 action 键 → 中文。
 *
 * 这张表必须与 api/routes/admin.py 里 `audit(...)` 的每一处调用一一对应，
 * 少一条就会在页面上露出一个英文键（`user.retention`），
 * 契约测试会把两边对起来查。
 */
export const AUDIT_LABEL: Record<string, string> = {
  "user.approved": "批准账号",
  "user.rejected": "拒绝账号",
  "user.disabled": "停用账号",
  "user.bulk_delete": "批量删除账号",
  "registration.pause_security": "暂停公开注册",
  "user.delete": "删除账号",
  "user.reset_password": "重置密码",
  "user.revoke_sessions": "强制下线",
  "user.retention": "调整保存期限",
  "user.cleanup": "代清理过期数据",
  "registration.update": "修改注册准入",
  "invite.create": "创建邀请码",
  "invite.revoke": "撤销邀请码",
  "shared_ai.update": "更新共享 AI",
  "shared_ai.clear": "取消共享 AI",
  "extension.update": "更新扩展下载地址",
  "extension.clear": "移除扩展下载地址",
};

export function auditLabel(entry: Pick<AuditEntry, "action">): string {
  return AUDIT_LABEL[entry.action] ?? entry.action;
}

/**
 * 按邮箱 / 动作过滤操作记录。大小写不敏感的子串匹配，空串等于不筛。
 *
 * 在客户端筛：这一页一次只取最近 100 条（`fetchAudit(100)`），本来就在内存里，
 * 为一个筛选框再去服务端问一次只会让键入卡半拍。要翻更早的记录是另一件事
 * （需要服务端支持游标），这里不假装自己能做到。
 *
 * 匹配四个字段：操作者邮箱、对象邮箱、动作键（`user.disabled`）、动作中文名
 * （「停用账号」）。摘要 detail **不参与**——它是一句自由文本，混进来会让
 * 「搜 owner」把所有提到 owner 的摘要也捞出来，筛选就不再是筛选。
 */
export function filterAudit(entries: readonly AuditEntry[], query: string): AuditEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((entry) =>
    [entry.actor_email, entry.target_email ?? "", entry.action, auditLabel(entry)].some(
      (field) => field.toLowerCase().includes(needle),
    ),
  );
}

/* ── 平台 ─────────────────────────────────────────────────────────────── */

const SOURCE_LABEL: Record<string, string> = {
  upload: "本地上传",
  bilibili: "B 站",
  youtube: "YouTube",
  douyin: "抖音",
  xiaoe: "小鹅通",
  transcript: "字幕导入",
  recording: "浏览器录音",
  demo: "演示任务",
};

export function sourceLabel(source: string): string {
  return SOURCE_LABEL[source] ?? source;
}

/** 概览里的失败芯片：只留有失败的，按次数从多到少。 */
export function failureChips(
  failures: Record<string, number> | null | undefined,
): Array<{ source: string; label: string; count: number }> {
  return Object.entries(failures ?? {})
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([source, count]) => ({ source, label: sourceLabel(source), count }));
}

/* ── 站内防护 ─────────────────────────────────────────────────────────── */

/**
 * 事件代号 → 站长看得懂的说法。
 *
 * 后端用的是稳定的机器代号（services/abuse.py 里 `record` / `check` 的 kind），
 * 翻译放在前端：改一句中文不该要重启服务。没收录的代号原样显示，好过吞掉一个
 * 真实发生过的事件。
 */
const ABUSE_LABEL: Record<string, string> = {
  login: "登录被限流",
  "login-failed": "登录失败",
  register: "注册被限流",
  "register-rejected": "注册被拒",
  invite: "邀请码查询被限流",
  "invite-miss": "邀请码无效",
  "change-password": "改密码被限流",
  "password-change-failed": "原密码错误",
  "account-budget": "账号请求超额",
  "ai-test": "AI 连接测试被限流",
  question: "追问被限流",
};

export interface AbuseRow {
  kind: string;
  label: string;
  lastHour: number;
  lastDay: number;
  sources: Array<{ source: string; count: number }>;
}

/** 按「最近一天」从多到少排；一天里一次都没发生过的不占地方。 */
export function abuseRows(
  abuse:
    | {
        kinds?: Record<string, { last_hour: number; last_day: number; total: number }>;
        top_sources?: Record<string, Array<[string, number]>>;
      }
    | null
    | undefined,
): AbuseRow[] {
  const kinds = abuse?.kinds ?? {};
  const sources = abuse?.top_sources ?? {};
  return Object.entries(kinds)
    .filter(([, counts]) => (counts?.last_day ?? 0) > 0)
    .sort((a, b) => (b[1].last_day ?? 0) - (a[1].last_day ?? 0) || a[0].localeCompare(b[0]))
    .map(([kind, counts]) => ({
      kind,
      label: ABUSE_LABEL[kind] ?? kind,
      lastHour: counts.last_hour ?? 0,
      lastDay: counts.last_day ?? 0,
      sources: (sources[kind] ?? [])
        .slice(0, 3)
        // 来源是攻击者填得出来的东西（登录失败记的就是他敲进来的那串邮箱）。
        // React 会转义，但一串两百字符的垃圾照样能把这张卡撑变形。
        .map(([source, count]) => ({ source: source.slice(0, 60), count })),
    }));
}

/* ── 分区（hash 路由）─────────────────────────────────────────────────── */

export const SECTIONS = [
  "overview", "users", "access", "shared-ai", "extension", "audit",
] as const;
export type SectionId = (typeof SECTIONS)[number];

export const SECTION_LABEL: Record<SectionId, string> = {
  overview: "运行概览",
  users: "账号管理",
  access: "注册与名额",
  "shared-ai": "共享 AI",
  extension: "浏览器扩展",
  audit: "操作记录",
};

/**
 * 「账号管理」那个标题的 id。
 *
 * 删除账号之后整行连同刚才按下的那颗按钮一起消失，焦点无处可还——只能交给
 * 这一层仍然存在的东西。写成常量而不是两处各写一遍字符串：一旦对不上，
 * 焦点会静悄悄地掉回 `<body>`，而这正是这次要修的毛病。
 */
export const USERS_TITLE_ID = "admin-users-title";

/** 认不出来的 hash 一律回到运行概览，不留空白页。 */
export function sectionFromHash(hash: string): SectionId {
  const raw = hash.replace(/^#/, "");
  return (SECTIONS as readonly string[]).includes(raw) ? (raw as SectionId) : "overview";
}

export function bulkDeletableUsers(users: readonly AdminUser[], currentId: string | null): AdminUser[] {
  return users.filter(user => user.id !== currentId && user.role !== "admin" &&
    user.usage.active_count === 0 && accountStatusOf(user) !== null);
}
export function selectedBulkUsers(users: readonly AdminUser[], selection: Record<string, string>, currentId: string | null): AdminUser[] {
  return bulkDeletableUsers(users, currentId).filter(user => selection[user.id] === user.status);
}
