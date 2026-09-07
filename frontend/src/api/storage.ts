/**
 * 「数据与空间」的后端契约（`/api/storage`）。
 *
 * 三个字段名容易望文生义，先说清楚：
 *   · `file_bytes` 是**媒体与导出文件**的真实大小（磁盘上量出来的）；
 *   · `data_bytes` 是**转录、笔记与问答**的逻辑估算（服务端按字段字节数 + 固定
 *     开销累加，见 infrastructure/storage.py 的 `user_storage_summary`），
 *     所以界面上必须继续说「估算」——把它说成实际占用是在骗人；
 *   · `expired_count` 才是「现在能清掉几个」，`finished_count` 是「已完成 + 失败」
 *     的总数。清理按钮的禁用态只能由前者推导，不能只看 busy。
 *
 * `next_expiry_at` 为 null 有两种真实情形：一个已完成任务都没有，或者全部
 * 已经过期。两种都不能说「下一项在 X 到期」，界面另有一句兜底文案。
 */
import { api } from "./client";

export interface StorageSummary {
  /** 后端只接受 7 或 14。 */
  retention_days: number;
  task_count: number;
  active_count: number;
  finished_count: number;
  expired_count: number;
  file_bytes: number;
  data_bytes: number;
  total_bytes: number;
  next_expiry_at: string | null;
}

export function fetchStorage(signal?: AbortSignal): Promise<StorageSummary> {
  return api<StorageSummary>("/api/storage", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

/**
 * 改保存期限。7 / 14 之外的值服务端回 400
 * 「保存期限只能是 7 天或 14 天」——那句话原样透传给用户。
 */
export function setRetentionDays(days: number): Promise<StorageSummary> {
  return api<StorageSummary>("/api/storage", {
    method: "PATCH",
    body: { retention_days: days },
  });
}

export type CleanupMode = "expired" | "finished";

export interface CleanupOutcome {
  /** 被删掉的任务 id。界面只用它的长度，不展示 id。 */
  deleted: string[];
  failed_count: number;
  freed_bytes: number;
}

export interface CleanupResponse {
  result: CleanupOutcome;
  /** 清理后的新摘要。服务端一并回来，前端不必再发一次 GET。 */
  storage: StorageSummary;
}

export function cleanupStorage(mode: CleanupMode): Promise<CleanupResponse> {
  return api<CleanupResponse>("/api/storage/cleanup", { method: "POST", body: { mode } });
}
