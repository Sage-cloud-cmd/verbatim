import type {
  JobError,
  MediaCleared,
  NotesState,
  Platform,
  TranscriptState,
  VideoSummary,
} from "@verbatim/contract";
import { formatTimestamp, splitHashtags } from "@verbatim/core";
import { describeJobError, isSettingsProblem } from "../api/errors";
import type { IconName } from "../components/icons.gen";

export const platformLabel: Record<Platform, string> = {
  bilibili: "B 站",
  douyin: "抖音",
  xiaoe: "小鹅通",
  xuecheng: "学丞",
  youtube: "YouTube",
  web: "网页链接",
  upload: "本地上传",
};

// ---------------------------------------------------------------- long titles

export { splitHashtags };

/** At most `max` characters (code points, so an emoji is never cut in half), then "…". */
export function truncate(text: string, max: number): string {
  const chars = Array.from(text.trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max).join("").trimEnd()}…`;
}

/** A video title quoted inside a sentence (toasts, confirmations, labels): no tags, kept short. */
export function shortTitle(title: string, max = 24): string {
  return truncate(splitHashtags(title).text, max) || "（无标题）";
}

/**
 * The name an export downloads as: the title without its tags, cut to `max` characters, with the
 * characters Windows and macOS refuse in file names replaced.
 */
export function exportFilename(title: string, extension: string, max = 60): string {
  const clean = splitHashtags(title)
    .text.replace(/\s+/g, " ")
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "_");
  const base = Array.from(clean)
    .slice(0, max)
    .join("")
    .replace(/^[\s._]+|[\s.]+$/g, "");
  return `${base || "verbatim"}.${extension}`;
}

export type TitleSize = "l" | "m" | "s" | "xs";

/**
 * How large the detail page sets a title: short ones keep the full display size, longer ones step
 * down. Length is measured in CJK characters; a Latin letter is about half as wide.
 */
export function titleSize(text: string): TitleSize {
  let width = 0;
  for (const char of text) width += (char.codePointAt(0) ?? 0) <= 0x24f ? 0.55 : 1;
  if (width <= 22) return "l";
  if (width <= 40) return "m";
  if (width <= 64) return "s";
  return "xs";
}

export function formatDuration(ms: number | null): string {
  return ms === null ? "" : formatTimestamp(ms);
}

/** The toast after audio was deleted: what went, and what was left because it was being transcribed. */
export function clearedMessage(cleared: MediaCleared): string {
  const freed =
    cleared.files > 0
      ? `已清理 ${cleared.files} 个音频，释放 ${formatBytes(cleared.bytes)}`
      : "没有可以清理的音频";
  return cleared.skipped > 0 ? `${freed}；${cleared.skipped} 个正在转录的视频跳过了` : freed;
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

/** What takes a queue position's place while nothing is working the queue off. */
export const WORKER_DOWN = "转录服务暂时没在运行";

/**
 * `workerDown`: the server says its worker is not running. A place in the queue then means
 * nothing, so the wait is named for what it is instead of 「排队中」 for ever.
 */
export function transcriptLabel(t: TranscriptState, workerDown = false): string {
  switch (t.state) {
    case "queued":
      if (workerDown) return WORKER_DOWN;
      return t.position ? `排队中 · 第 ${t.position} 位` : "排队中";
    case "fetching":
      // How much of the audio has arrived, when the source says how big it is.
      return typeof t.progress === "number" ? `正在获取音频 ${t.progress}%` : "正在获取音频";
    case "transcribing":
      return `转录中 ${t.progress}%`;
    case "ready":
      return "已转录";
    case "failed":
      return `转录失败：${describeJobError(t.error.code)}`;
  }
}

/**
 * The toast once a link or a file has been taken: where its transcript stands, as the answer
 * says, and nothing it does not say. A place in the queue only when the answer gives one; none
 * (not ready to be picked up yet) promises no time. `before`: the video as the page held it
 * before this answer, if it did. A link already in the library (`reused`) is queued again only
 * when its transcription had failed (apps/api library.ts `reuse`); queued or under way for
 * another reason, it is told as a link just taken, which it may well be: sent again while the
 * server restarted, after the first try had gone through.
 */
export function submittedText(
  { video, reused }: { video: Pick<VideoSummary, "transcript">; reused: boolean },
  before?: Pick<VideoSummary, "transcript">,
): string {
  const t = video.transcript;
  if (reused) {
    if (t.state === "queued" && before?.transcript.state === "failed")
      return "这个视频已在库里，上次转录失败，已重新排队";
    if (t.state === "ready" || t.state === "failed") return "这个视频已经在库里了";
  }
  switch (t.state) {
    case "queued":
      return t.position ? `已提交，排第 ${t.position} 位` : "已提交，等待转录";
    case "fetching":
      return "已提交，正在获取音频";
    case "transcribing":
      return "已提交，正在转录";
    default:
      return "已提交";
  }
}

/** How much of a card's ring is drawn while audio is being fetched: a quarter, spinning. */
const FETCHING_SHARE = 25;

/**
 * How much of a card's progress ring is filled, 0–100. Fetching has no percentage (its quarter
 * arc spins); transcribing fills from there, so the arc never shrinks when the first 「转录中 0%」
 * arrives.
 */
export function ringShare(t: TranscriptState): number {
  if (t.state === "fetching") return FETCHING_SHARE;
  if (t.state === "transcribing") return Math.max(FETCHING_SHARE, t.progress);
  return t.state === "ready" ? 100 : 0;
}

export function notesLabel(n: NotesState): string {
  switch (n.state) {
    case "waiting":
      return "笔记：转录完成后生成";
    case "unconfigured":
      return "笔记：未配置笔记模型";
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

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const STAMP = /\[\d{1,2}:\d{2}(?::\d{2})?\]/g;

/**
 * About how much a notes draft or the model's thinking says, in 字: a Chinese (or kana, hangul)
 * character or a word in any other script counts one; timestamps, Markdown marks, punctuation and
 * spaces count nothing.
 */
export function liveLength(text: string): number {
  const plain = text.replace(STAMP, " ");
  const cjk = plain.match(CJK)?.length ?? 0;
  const words = plain.replace(CJK, " ").match(WORD)?.length ?? 0;
  return cjk + words;
}

/** "约 N 字" without a figure that flickers every second: tens from 100 on. */
function about(text: string): number {
  const length = liveLength(text);
  return length < 100 ? length : Math.round(length / 10) * 10;
}

/**
 * What a notes job is doing, from its progress, its draft and the model's thinking. The bands are
 * the ones the notes writer reports in: long transcripts are read in chunks up to 60 % before
 * anything is written, the write-up stays under 90 %, and from 90 % the notes are being tidied.
 */
export function notesWritingLabel(
  progress: number,
  draft: string | null,
  thinking: string | null,
): string {
  if (progress >= 90) return "正在整理";
  if (draft) return `正在写笔记 · 已写约 ${about(draft)} 字`;
  if (thinking) return `正在深度思考 · 已想约 ${about(thinking)} 字`;
  if (progress > 0 && progress < 60) return `正在读转录 ${progress}%`;
  return "模型正在阅读和思考…";
}

/**
 * The thinking panel's title. While the model thinks the progress card above already counts the
 * characters, so the panel only names itself.
 */
export function thinkingTitle(thinking: string, done: boolean): string {
  return done ? `已深度思考（约 ${about(thinking)} 字）` : "思考过程";
}

/** A timestamp still arriving at the very end: `[`, `[01`, `[01:2`… */
/** A time still arriving at the end of a draft: `[00:1`, or a range up to `[00:09 ~ 00:3`. */
const HALF_STAMP =
  /\[\d{0,2}(?::\d{0,2}){0,2}(?:\s*(?:[~～\-–—至到]\s*\d{0,2}(?::\d{0,2}){0,2})?)?$/;

/**
 * A draft cut off mid-stream, made safe to render: a timestamp still arriving at the end is
 * dropped, and on the last line a `**` or `` ` `` that has not been closed yet (or a lone `*`, half
 * of one) is left out, so the half-written text never flashes up as stray marks. A code fence
 * line is left alone.
 */
export function tidyDraftTail(draft: string): string {
  const text = draft.replace(HALF_STAMP, "");
  const at = text.lastIndexOf("\n") + 1;
  let line = text.slice(at);
  if (/(^|[^*])\*$/.test(line)) line = line.slice(0, -1);
  const dropLast = (mark: string) => {
    const index = line.lastIndexOf(mark);
    line = line.slice(0, index) + line.slice(index + mark.length);
  };
  if ((line.split("**").length - 1) % 2 === 1) dropLast("**");
  if (!line.trimStart().startsWith("```") && (line.split("`").length - 1) % 2 === 1) dropLast("`");
  return text.slice(0, at) + line;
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

/**
 * Why a job failed, for a card. A refusal for the account carries the provider's own reason in
 * plain words (欠费, 免费额度用完即停…), which is what the person acts on: the card shows the first
 * one (the primary's), without its HTTP code; anything else keeps the general line.
 */
export function cardFailure(prefix: string, error: JobError, general: string): string {
  if (!isSettingsProblem(error.code) || !error.detail) return general;
  const first = error.detail
    .split("；")[0]
    ?.replace(/（HTTP [^）]*）$/, "")
    .trim();
  return first ? `${prefix}：${first}` : general;
}
