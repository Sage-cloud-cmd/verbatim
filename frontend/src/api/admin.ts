/**
 * 站长后台的后端契约（`/api/admin/*`）。
 *
 * 三条纪律：
 *   1. **只有元数据**。后台从来拿不到会员的任务标题、转录、笔记与问答，
 *      这一层也就不许出现 title / segments / summary_md / transcript 这类字段名
 *      （见 tests/test_admin_privacy.py 与 tests/test_admin_next_contract.py）。
 *   2. 每一条写操作在页面上都必须包在 `useAsyncAction` / `ConfirmAction` 里。
 *      老 admin.js 的 `runUserAction` 与 `resetPassword` 没有任何在飞行中的闸，
 *      连点两次「重置密码」会真的生成两个临时密码——先发的那个立刻作废，
 *      而站长手里拿着的往往正是先发的那个。
 *   3. 明文只出现一次：邀请码只在 POST /invites 的响应里、临时密码只在
 *      POST /reset-password 的响应里。两者都不许写进任何浏览器存储。
 */
import { api } from "./client";

/* ── 账号 ─────────────────────────────────────────────────────────────── */

/** 与后端四个账号状态一一对应，不要在这之外新增值。 */
export type AccountStatus = "pending" | "approved" | "disabled" | "rejected";

/** 每个账号的用量。全是计数与字节数，没有任何内容。 */
export interface AccountUsage {
  task_count: number;
  active_count: number;
  finished_count: number;
  expired_count: number;
  file_bytes: number;
  data_bytes: number;
  total_bytes: number;
  next_expiry_at: string | null;
  last_active_at: string | null;
}

export interface AdminUser {
  id: string;
  email: string;
  role: "user" | "admin";
  status: AccountStatus | string;
  must_change_password: boolean;
  retention_days: number | null;
  created_at: string | null;
  approved_at: string | null;
  usage: AccountUsage;
}

export function listAdminUsers(signal?: AbortSignal): Promise<AdminUser[]> {
  return api<AdminUser[]>("/api/admin/users", { ...(signal ? { signal } : {}) });
}

export function setUserStatus(userId: string, status: AccountStatus): Promise<AdminUser> {
  return api<AdminUser>(`/api/admin/users/${encodeURIComponent(userId)}/status`, {
    method: "PATCH",
    body: { status },
  });
}

export interface ResetPasswordResult {
  temporary_password: string;
  must_change_password: boolean;
}

/**
 * 重置密码。返回的明文**只有这一次**：服务端不再回显，刷新页面就没了。
 * 调用方必须把它放进内存里的一次性提示，绝不能写存储、不能进 URL、不能打日志。
 */
export function resetUserPassword(userId: string): Promise<ResetPasswordResult> {
  return api<ResetPasswordResult>(
    `/api/admin/users/${encodeURIComponent(userId)}/reset-password`,
    { method: "POST" },
  );
}

export interface DeleteUserResult {
  ok: boolean;
  deleted_tasks: number;
  freed_bytes: number;
}

export function deleteUser(userId: string): Promise<DeleteUserResult> {
  return api<DeleteUserResult>(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: "DELETE",
  });
}

export function revokeUserSessions(userId: string): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(
    `/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
    { method: "POST" },
  );
}

/** 后端只接受 7 或 14，页面上也只给这两个单选项。 */
export function setUserRetention(userId: string, retentionDays: number): Promise<AdminUser> {
  return api<AdminUser>(`/api/admin/users/${encodeURIComponent(userId)}/retention`, {
    method: "PATCH",
    body: { retention_days: retentionDays },
  });
}

export interface CleanupResult {
  deleted_count: number;
  failed_count: number;
  freed_bytes: number;
}

export function cleanupUserTasks(userId: string): Promise<CleanupResult> {
  return api<CleanupResult>(`/api/admin/users/${encodeURIComponent(userId)}/cleanup`, {
    method: "POST",
  });
}

/* ── 运行概览 ─────────────────────────────────────────────────────────── */

export interface AdminOverview {
  version: string;
  queue: {
    active: number;
    limit: number;
    per_user_limit: number;
    pending: number;
    processing: number;
  };
  worker: {
    active_workers: number;
    expected_workers: number;
    latest_heartbeat: string | null;
    max_age_seconds: number;
    ok: boolean;
  };
  disk: {
    free_bytes: number;
    total_bytes: number;
    min_free_bytes: number;
    below_threshold: boolean;
  };
  accounts: {
    users_total: number;
    users_pending: number;
    users_approved: number;
    users_rejected: number;
    users_disabled: number;
    tasks_total: number;
    tasks_pending: number;
    tasks_processing: number;
    tasks_success: number;
    tasks_failed: number;
  };
  registration: { open: boolean; max_users: number };
  seats_left: number;
  /** 按来源平台的失败任务计数。只有数字，没有标题、地址与错误原文。 */
  failures: Record<string, number>;
  /**
   * 站内防护的实时计数（后端 services/abuse.py）。
   *
   * 这是**内存态**：进程一重启就归零，`since` 是这一轮统计的起点（秒）。
   * 想要逐条的长期记录要去服务器上翻 nginx 日志——那边是 append-only 的文本，
   * 代价比每次攻击都往数据库写一行低得多。
   */
  abuse: {
    kinds: Record<string, { last_hour: number; last_day: number; total: number }>;
    /** 每类事件敲得最凶的几个来源（IP 或账号），给站长决定要不要封。 */
    top_sources: Record<string, Array<[string, number]>>;
    since: number;
    tracked_keys: number;
    evictions: number;
  };
}

export function fetchOverview(signal?: AbortSignal): Promise<AdminOverview> {
  return api<AdminOverview>("/api/admin/overview", { ...(signal ? { signal } : {}) });
}

/* ── 注册与名额 ───────────────────────────────────────────────────────── */

export interface RegistrationSettings {
  open: boolean;
  max_users: number;
  users_total: number;
  seats_left: number;
}

export function fetchRegistration(signal?: AbortSignal): Promise<RegistrationSettings> {
  return api<RegistrationSettings>("/api/admin/registration", { ...(signal ? { signal } : {}) });
}

export function saveRegistration(open: boolean, maxUsers: number): Promise<RegistrationSettings> {
  return api<RegistrationSettings>("/api/admin/registration", {
    method: "PATCH",
    body: { open, max_users: maxUsers },
  });
}

/* ── 邀请码 ───────────────────────────────────────────────────────────── */

export type InviteState = "active" | "used_up" | "expired";

export interface InviteRecord {
  id: string;
  label: string;
  created_at: string;
  expires_at: string | null;
  max_uses: number;
  used_count: number;
  used: Array<{ email?: string; at?: string }>;
  state: InviteState | string;
}

export interface CreateInviteInput {
  label: string;
  max_uses: number;
  /** null = 不过期。后端接受 1–90 天。 */
  ttl_days: number | null;
}

export interface CreateInviteResult {
  /** 明文邀请码。只有这一次，服务端只存哈希。 */
  code: string;
  invite: InviteRecord;
}

export function listInvites(signal?: AbortSignal): Promise<InviteRecord[]> {
  return api<InviteRecord[]>("/api/admin/invites", { ...(signal ? { signal } : {}) });
}

export function createInvite(input: CreateInviteInput): Promise<CreateInviteResult> {
  return api<CreateInviteResult>("/api/admin/invites", { method: "POST", body: input });
}

export function revokeInvite(inviteId: string): Promise<{ ok: boolean }> {
  return api<{ ok: boolean }>(`/api/admin/invites/${encodeURIComponent(inviteId)}`, {
    method: "DELETE",
  });
}

/* ── 共享 AI ──────────────────────────────────────────────────────────── */

/**
 * 全站共享 AI 配置。
 *
 * `has_key` 是服务端唯一会说的关于密钥的事——**密钥本身永远不会被返回**，
 * 所以页面上的密钥输入框永远是空的，保存时留空表示「沿用已存的那把」。
 */
export interface SharedAIState {
  shared_for_all: boolean;
  enabled: boolean;
  base_url: string;
  model: string;
  has_key: boolean;
}

export interface SharedAIInput {
  shared_for_all?: boolean;
  key: string;
  base_url: string;
  model: string;
}

export function fetchSharedAI(signal?: AbortSignal): Promise<SharedAIState> {
  return api<SharedAIState>("/api/admin/shared-ai", { ...(signal ? { signal } : {}) });
}

export function saveSharedAI(input: SharedAIInput): Promise<SharedAIState> {
  return api<SharedAIState>("/api/admin/shared-ai", { method: "PUT", body: input });
}

export function clearSharedAI(): Promise<SharedAIState> {
  return api<SharedAIState>("/api/admin/shared-ai", { method: "DELETE" });
}

/**
 * 共享 AI 自检的结果。
 *
 * `stream_ok` 是这里唯一不显然的一项：会员的 AI 笔记走长文流式输出，而中转站最常见的
 * 坏法是「短请求正常、长输出中途断」。只测得通不通会给出绿灯，然后每条视频的笔记都
 * 悄悄失败——所以服务端把长文自检的结果单独带回来，界面必须把它显示出来。
 */
export interface SharedAITestResult {
  ok: boolean;
  model: string;
  latency_ms: number;
  stream_ok?: boolean;
  stream_chars?: number;
  stream_detail?: string;
}

/** 测试共享 AI。填了密钥就测这份草稿，留空则测已保存的那把。 */
export function testSharedAI(input: SharedAIInput): Promise<SharedAITestResult> {
  return api<SharedAITestResult>("/api/admin/shared-ai/test", { method: "POST", body: input });
}

/* ── 浏览器扩展的下载地址 ─────────────────────────────────────────────── */

/**
 * 扩展包不由本站托管：站长把 ZIP 传到网盘，把分享链接填在这里。
 *
 * `url` 会原样变成工作台上的一个 href，所以服务端在**写入时**就校验它只能是
 * http(s)：填错了不会报错，只会静默变成一个注入点。
 */
export interface ExtensionDownloadState {
  configured: boolean;
  url: string;
  label: string;
  version: string;
  note: string;
}

export interface ExtensionDownloadInput {
  url: string;
  label: string;
  version: string;
  note: string;
}

export function fetchExtensionDownload(signal?: AbortSignal): Promise<ExtensionDownloadState> {
  return api<ExtensionDownloadState>("/api/admin/extension", { ...(signal ? { signal } : {}) });
}

export function saveExtensionDownload(
  input: ExtensionDownloadInput,
): Promise<ExtensionDownloadState> {
  return api<ExtensionDownloadState>("/api/admin/extension", { method: "PUT", body: input });
}

export function clearExtensionDownload(): Promise<ExtensionDownloadState> {
  return api<ExtensionDownloadState>("/api/admin/extension", { method: "DELETE" });
}

/* ── 操作记录 ─────────────────────────────────────────────────────────── */

export interface AuditEntry {
  id: string;
  actor_id: string | null;
  actor_email: string;
  action: string;
  target_id: string | null;
  target_email: string | null;
  detail: string;
  created_at: string;
}

export function fetchAudit(limit = 100, signal?: AbortSignal): Promise<AuditEntry[]> {
  return api<AuditEntry[]>(`/api/admin/audit?limit=${limit}`, { ...(signal ? { signal } : {}) });
}

export interface BulkDeleteUsersResult extends DeleteUserResult {
  deleted_count: number;
  cleanup_failed: number;
}
export function deleteUsers(users: { id: string; status: string }[]): Promise<BulkDeleteUsersResult> {
  return api<BulkDeleteUsersResult>("/api/admin/users/bulk-delete", { method: "POST", body: { users } });
}
