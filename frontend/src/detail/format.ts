/** 详情页的短文案。全部纯函数，便于单测与跨批次复用。 */

/**
 * 时间码。`mm:ss`，超过一小时才升到 `hh:mm:ss`。
 *
 * 与老实现 `static/detail.js`（已删除）的 formatTime 一致（分钟补零），这样导出文件、
 * 笔记里的 `[mm:ss]` 与界面上的时间戳三者字面量相同，用户对得上。
 */
export function formatTimecode(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 「1 小时 12 分」这种给人读的长度，用于顶栏元信息。 */
export function formatLength(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total <= 0) return "";
  if (total < 60) return `${total} 秒`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

const SOURCE_LABEL: Record<string, string> = {
  bilibili: "B 站",
  youtube: "YouTube",
  douyin: "抖音",
  xiaoe: "小鹅通",
  upload: "本地文件",
  recording: "录音",
  demo: "演示任务",
};

export function sourceLabel(sourceType: string | null | undefined): string {
  if (!sourceType) return "转录任务";
  return SOURCE_LABEL[sourceType] ?? "转录任务";
}

/** 任务此刻能不能被内容类操作使用（生成、翻译、提问都要求它为真）。 */
export function canUseContent(task: {
  status: string;
  segments?: unknown[] | null;
} | null | undefined): boolean {
  return Boolean(task && task.status === "success" && (task.segments?.length ?? 0) > 0);
}

/** 状态说明。失败时把服务端的原因原样带出来，不要吞掉。 */
export function statusExplanation(
  task: { status: string; error?: string | null; segments?: unknown[] | null } | null | undefined,
): string {
  if (!task) return "任务尚未加载";
  if (task.status === "success") {
    return canUseContent(task) ? "转录完成" : "任务成功，但转录片段为空";
  }
  if (task.status === "failed") return `转录失败：${task.error || "未提供错误详情"}`;
  if (task.status === "processing") return "正在转录，完成后这一页会自动更新";
  return "已排队，等待转录";
}
