/**
 * 「数据与空间」的纯逻辑：把一份摘要翻译成这一屏要显示的每一句话。
 *
 * 单独抽出来的理由是**禁用态**。老 `static/data-space.js`（已删除）的 `setBusy` 把
 * 「正在请求」和「没有可清理的数据」两件事混在同一个 `disabled` 赋值里：
 *
 *     control.disabled = busy || (control === cleanupExpired && summary && !summary.expired_count)
 *
 * 于是一旦某次请求抛错、`setBusy(false)` 在 finally 之外被绕过，按钮就会停在
 * 一个与数据无关的禁用态；反过来，`summary` 还没到（null）时 `!summary.expired_count`
 * 整段是 falsy，按钮是**可点的**，点下去清 0 个。
 *
 * 这里把两件事分开：可点与否只由摘要推导（下面的函数），"正在请求" 由
 * useAsyncAction 的 pending 单独负责。两者在组件里各管各的。
 */
// 显式带 .ts 后缀（tsconfig 开了 allowImportingTsExtensions）：这个模块要能被
// `node --test` 直接跑，而 Node 的 ESM 解析不会替你补后缀。仓库里其余跨模块
// 引用都是 `import type`（类型会被擦掉，不产生真实解析），只有这一处引的是值。
import { formatBytes } from "../workbench/format.ts";
import type { CleanupOutcome, StorageSummary } from "../api/storage";

/** 后端只接受这两个值（api/schemas.py + storage.set_user_retention_days）。 */
export const RETENTION_CHOICES = [7, 14] as const;

export interface StorageView {
  total: string;
  files: string;
  data: string;
  /** 「12 个任务，2 个处理中，3 个可清理」。后两段没有就不说。 */
  counts: string;
  /** 下一项到期。没有可到期的任务时换一句，不硬编一个假日期。 */
  expiry: string;
  cleanupExpiredLabel: string;
  cleanupExpiredDisabled: boolean;
  cleanupFinishedDisabled: boolean;
}

function formatDate(value: string | null): string {
  if (!value) return "";
  // 与 workbench/format.ts 同一条：历史数据里有不带时区的 ISO，按 UTC 补齐。
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function storageView(summary: StorageSummary): StorageView {
  const parts = [`${summary.task_count} 个任务`];
  if (summary.active_count) parts.push(`${summary.active_count} 个处理中`);
  if (summary.expired_count) parts.push(`${summary.expired_count} 个可清理`);
  const expiry = formatDate(summary.next_expiry_at);
  return {
    total: formatBytes(summary.total_bytes),
    files: formatBytes(summary.file_bytes),
    data: formatBytes(summary.data_bytes),
    counts: parts.join("，"),
    expiry: expiry
      ? `下一项任务预计在 ${expiry} 到期。进行中的任务不会被清理。`
      : `任务完成后保存 ${summary.retention_days} 天。进行中的任务不会被清理。`,
    cleanupExpiredLabel: summary.expired_count
      ? `清理 ${summary.expired_count} 个已过期任务`
      : "暂无已过期数据",
    // 禁用与否**只**看摘要。请求在飞行中由按钮自己的 loading 负责。
    cleanupExpiredDisabled: summary.expired_count === 0,
    cleanupFinishedDisabled: summary.finished_count === 0,
  };
}

/** 清理结果那一行。三种结局的文案沿用老页面。 */
export function cleanupResultText(result: CleanupOutcome): { text: string; ok: boolean } {
  const deleted = Array.isArray(result.deleted) ? result.deleted.length : 0;
  const failed = Number(result.failed_count) || 0;
  if (failed) {
    return {
      text: `已删除 ${deleted} 个任务，另有 ${failed} 个未能清理，请稍后重试。`,
      ok: false,
    };
  }
  return {
    text: deleted
      ? `已删除 ${deleted} 个任务，释放 ${formatBytes(Number(result.freed_bytes) || 0)}。`
      : "没有需要清理的数据。",
    ok: true,
  };
}

export function retentionSavedText(days: number): string {
  return `以后完成的任务会按 ${days} 天保存，现有任务也按新期限计算。`;
}
