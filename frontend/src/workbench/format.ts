/** 任务行里那些「一眼扫过去」的短文案。全部纯函数，便于单测。 */

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** 「预计还需 N 分钟」。不足一分钟就说「快好了」，不显示 0 分钟。 */
export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "";
  if (seconds <= 45) return "快好了";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `预计还需 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `预计还需 ${hours} 小时 ${rest} 分` : `预计还需 ${hours} 小时`;
}

function parseTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  // 后端写的是 ISO，但历史数据里有不带时区的；按 UTC 补齐，避免整体差 8 小时。
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function clockOf(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 「今天 14:22」「昨天 15:32」「3 天前」「2026-08-11」。 */
export function formatWhen(value: string | null | undefined, now: Date = new Date()): string {
  const date = parseTime(value);
  if (!date) return "";
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(date)) / 86_400_000);
  if (days <= 0) return `今天 ${clockOf(date)}`;
  if (days === 1) return `昨天 ${clockOf(date)}`;
  if (days < 7) return `${days} 天前`;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
