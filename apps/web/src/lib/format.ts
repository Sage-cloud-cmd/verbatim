import type { NotesState, Platform, TranscriptState, VideoSummary } from "@verbatim/contract";
import { formatTimestamp } from "@verbatim/core";
import { describeJobError } from "../api/errors";
import type { IconName } from "../components/Icon";

export const platformLabel: Record<Platform, string> = {
  bilibili: "B 站",
  douyin: "抖音",
  xiaoe: "小鹅通",
  youtube: "YouTube",
  web: "网页链接",
  upload: "本地上传",
};

export function formatDuration(ms: number | null): string {
  return ms === null ? "" : formatTimestamp(ms);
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
  // "4 GB" rather than "4.0 GB"; "1.1 GB" keeps its decimal.
  return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))} ${units[unit]}`;
}

const dateTime = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** "刚刚", "5 分钟前", "3 小时前", "2 天前", then the date. */
export function formatRelative(iso: string, now = Date.now()): string {
  const diff = Math.max(0, now - new Date(iso).getTime());
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return formatDateTime(iso).slice(0, 10);
}

export function transcriptLabel(t: TranscriptState): string {
  switch (t.state) {
    case "queued":
      return t.position ? `排队中 · 第 ${t.position} 位` : "排队中";
    case "fetching":
      return "正在获取音频";
    case "transcribing":
      return `转录中 ${t.progress}%`;
    case "ready":
      return "已转录";
    case "failed":
      return `转录失败：${describeJobError(t.error.code)}`;
  }
}

export function notesLabel(n: NotesState): string {
  switch (n.state) {
    case "waiting":
      return "笔记：转录完成后生成";
    case "unconfigured":
      return "笔记：未配置 LLM";
    case "none":
      return "笔记：还没生成";
    case "queued":
      return "笔记排队中";
    case "generating":
      return `笔记生成中 ${n.progress}%`;
    case "ready":
      return n.stale ? "有笔记 · 可能过时" : n.edited ? "有笔记 · 已编辑" : "有笔记";
    case "failed":
      return `笔记生成失败：${describeJobError(n.error.code)}`;
  }
}

export function transcriptIcon(t: TranscriptState): IconName {
  switch (t.state) {
    case "queued":
      return "schedule";
    case "fetching":
      return "downloading";
    case "transcribing":
      return "graphic_eq";
    case "ready":
      return "check";
    case "failed":
      return "error";
  }
}

export function notesIcon(n: NotesState): IconName {
  switch (n.state) {
    case "waiting":
      return "hourglass_empty";
    case "unconfigured":
      return "key";
    case "none":
      return "edit_note";
    case "queued":
      return "schedule";
    case "generating":
      return "autorenew";
    case "ready":
      return n.stale ? "history" : "description";
    case "failed":
      return "error";
  }
}

export type Tone = "neutral" | "busy" | "ok" | "warn" | "error";

export function transcriptTone(t: TranscriptState): Tone {
  if (t.state === "ready") return "ok";
  if (t.state === "failed") return "error";
  return "busy";
}

export function notesTone(n: NotesState): Tone {
  if (n.state === "ready") return n.stale ? "warn" : "ok";
  if (n.state === "failed") return "error";
  if (n.state === "queued" || n.state === "generating") return "busy";
  return "neutral";
}

/** Whether something about this video is still moving, i.e. worth polling for. */
export function isInProgress(v: Pick<VideoSummary, "transcript" | "notes">): boolean {
  const t = v.transcript.state;
  const n = v.notes.state;
  return (
    t === "queued" ||
    t === "fetching" ||
    t === "transcribing" ||
    n === "queued" ||
    n === "generating"
  );
}
