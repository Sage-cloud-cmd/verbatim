import type {
  ApiErrorCode,
  JobError,
  NotesState,
  TranscriptState,
  VideoSummary,
} from "@verbatim/contract";
import { describeJobError, formatTimestamp } from "@verbatim/core";
import type { VideoPage } from "../capture/pages";
import type { LessonState, RunEnd, RunProgress } from "../capture/xuecheng";
import type { Failure } from "./api";
import type { ImportStage, TabState } from "./messages";

// Every status line the popup, the in-page panel and the launcher show, in one place. Job failures
// use the website's own wording (`describeJobError`).

export type Tone = "plain" | "busy" | "accent" | "error";

export function transcriptStatus(state: TranscriptState): string {
  switch (state.state) {
    case "queued":
      return state.position === null ? "排队中" : `排队中（第 ${state.position} 位）`;
    case "fetching":
      return typeof state.progress === "number"
        ? `正在获取音频 ${state.progress}%`
        : "正在获取音频";
    case "transcribing":
      return `转录中 ${state.progress}%`;
    case "ready":
      return "转录完成";
    case "failed":
      return "转录失败";
  }
}

export function notesStatus(state: NotesState): string {
  switch (state.state) {
    case "waiting":
      return "笔记等转录完成后生成";
    case "unconfigured":
      return "没配写笔记的模型";
    case "none":
      return "还没有笔记";
    case "queued":
      return "笔记排队中";
    case "generating":
      return `笔记生成中 ${state.progress}%`;
    case "ready":
      return state.stale ? "笔记可能过时了" : "笔记已生成";
    case "failed":
      return "笔记生成失败";
  }
}

/** The panel's one-line status: the transcript until it is done, then the notes. */
export function statusLine(video: Pick<VideoSummary, "transcript" | "notes">): {
  text: string;
  tone: Tone;
} {
  const t = video.transcript;
  if (t.state !== "ready") {
    return { text: transcriptStatus(t), tone: t.state === "failed" ? "error" : "busy" };
  }
  const n = video.notes;
  const tone: Tone =
    n.state === "failed"
      ? "error"
      : n.state === "queued" || n.state === "generating"
        ? "busy"
        : "plain";
  return { text: notesStatus(n), tone };
}

/** `转录失败：语音识别服务拒绝了访问` */
export function failureText(what: "转录" | "笔记生成", error: JobError): string {
  return `${what}失败：${describeJobError(error.code)}`;
}

/**
 * `ready.retryFailed`: the video was sent to be transcribed again and that did not work out. The
 * transcript on screen is the earlier one, untouched; this says so, and why.
 */
export function retryFailedText(error: JobError): string {
  return `重新转录失败：${describeJobError(error.code)}。下面是之前的原文。`;
}

/**
 * Why a failed video has 「重新交给 Verbatim」 in place of 「重新转录」: the server has no audio
 * for it (`VideoDetail.transcribeAgain` is false) — the download itself failed, or the audio was
 * cleared — but the page it came from is right here and can hand it over again.
 */
export const HAND_OVER_AGAIN_HINT = "服务器没有音频，请刷新页面后重新交给 Verbatim。";

/** A lookup or status read that failed, as the launcher and the panel show it. */
export type Problem = {
  message: string;
  code: ApiErrorCode | null;
  transient: Failure["transient"] | null;
};

/** A request ran into its deadline and is being made again by itself. */
export const SLOW_RETRYING = "连接慢，正在重试";

/** An action (hand over, transcribe again, write notes) whose answer never arrived. */
export const NO_ANSWER = "没等到回音，没变化就再点一次。";

/**
 * `transcriptInfo.backupBecause`: the backup recognizer made this transcript, and why the primary
 * was left (欠费, 超时…), in the website's words. `partial`: the backup was used for some stretches
 * only, which the reason then names; it may have heard nothing there either (「…备用服务也没识别出
 * 文字」), so it is said to have been used, not to have recognised them. The same words as the
 * website and MCP.
 */
export function backupText(reason: string, partial = false): string {
  return partial ? `有几段由兜底那家补上：${reason}` : `这次全部由兜底那家转写：${reason}`;
}

/**
 * Whether more than one recognizer made the transcript: its `engine` then names each, joined by
 * " + " (the primary for most of it, the backup for the stretches the primary failed).
 */
export function enginesShared(engine: string | null): boolean {
  return engine?.includes(" + ") === true;
}

/** `transcriptInfo.speakersMissing`: voices were to be told apart, and the transcript has none. */
export function speakersMissingText(reason: string): string {
  return `没有分出说话人：${reason}`;
}

/**
 * `transcriptInfo.gaps`: stretches that held sound but came back without text. How many, the
 * first three of them, and that the transcript has nothing there; null when nothing is missing.
 */
export function gapsText(gaps: readonly { startMs: number; endMs: number }[]): string | null {
  if (gaps.length === 0) return null;
  const named = gaps
    .slice(0, 3)
    .map((gap) => `${formatTimestamp(gap.startMs)}–${formatTimestamp(gap.endMs)}`)
    .join("、");
  const more = gaps.length > 3 ? " 等" : "";
  return `有 ${gaps.length} 段没识别出文字：${named}${more}`;
}

/**
 * The line under the text recognised so far: how far it reaches, and of how much; once the
 * transcript is stored (`finished`, or the answer said so), that it is about to take its place.
 * The website's words.
 */
export function soFarLine(
  held: { coveredMs: number; durationMs: number | null; transcriptRevision: number | null },
  finished = false,
): string {
  if (finished || held.transcriptRevision !== null) return "识别完了，正在换成完整原文…";
  const total = held.durationMs === null ? "" : ` / ${formatTimestamp(held.durationMs)}`;
  return `识别中，已到 ${formatTimestamp(held.coveredMs)}${total}`;
}

/** `VideoDetail.transcriptInfo.speakersPending`: the text is complete, its speakers are not. */
export const SPEAKERS_PENDING = "正在区分说话人…";

/** What a failed read says: its own reason, or that it is being tried again. */
export function problemText(problem: Problem): string {
  return problem.transient === "slow" ? SLOW_RETRYING : problem.message;
}

export function problemOf(failure: Failure): Problem {
  return {
    message: failure.message,
    code: failure.code ?? null,
    transient: failure.transient ?? null,
  };
}

/**
 * What is going on while a page is handed over, and for how long. Nothing is said to be with the
 * server before it was sent.
 */
export function importStageText(
  platform: VideoPage["platform"],
  stage: ImportStage,
  seconds: number,
): string {
  const waited = seconds >= 3 ? ` ${seconds} 秒` : "";
  const media = platform === "douyin" || platform === "xiaoe";
  if (stage === "reading") {
    const what =
      platform === "youtube"
        ? "正在读取字幕…"
        : platform === "bilibili"
          ? "正在查找字幕…"
          : "正在读取音频地址…";
    return `${what}${waited}`;
  }
  if (!media) return `已提交，等服务器回音…${waited}`;
  // A server that downloads inside the request answers only once it has the audio.
  const long = seconds >= 10 ? "，大文件要一两分钟" : "";
  return `服务器正在取音频…${waited}${long}`;
}

/** On a page that plays a video the extension cannot take: what it can take on that site. */
export function unsupportedHint(platform: VideoPage["platform"]): string {
  switch (platform) {
    case "youtube":
      return "只支持视频、Shorts 和直播回放。";
    case "bilibili":
      return "只支持普通视频和番剧、影视单集。";
    case "douyin":
      return "只支持点开的单个视频，推荐流不行。";
    case "xiaoe":
      return "只支持视频课的播放页。";
  }
}

/**
 * The few characters on the in-page launcher. `tab` is what the page's lookup said, null until it
 * answers: the launcher is there from the start and says 「转文字」, which is also what a click
 * does on a page that turns out not to be in Verbatim yet.
 */
export function launcherLabel(view: {
  tab: TabState | null;
  problem: Problem | null;
  importing: boolean;
}): { text: string; tone: Tone } {
  const { tab, problem } = view;
  if (problem?.code === "unauthorized" || tab?.paired === false) {
    return { text: "连接", tone: "plain" };
  }
  if (problem) {
    return problem.transient === "slow"
      ? { text: SLOW_RETRYING, tone: "busy" }
      : { text: "连不上", tone: "error" };
  }
  if (view.importing || tab?.importing) return { text: "提交中", tone: "plain" };
  const video = tab?.video;
  if (!video) return { text: "转文字", tone: "plain" };
  const t = video.transcript;
  switch (t.state) {
    case "queued":
      return { text: "排队", tone: "busy" };
    case "fetching":
      return {
        text: typeof t.progress === "number" ? `获取音频 ${t.progress}%` : "获取音频",
        tone: "busy",
      };
    case "transcribing":
      return { text: `转录 ${t.progress}%`, tone: "busy" };
    case "failed":
      return { text: "失败", tone: "error" };
    case "ready":
      break;
  }
  switch (video.notes.state) {
    case "queued":
      return { text: "笔记排队", tone: "busy" };
    case "generating":
      return { text: "笔记生成中", tone: "busy" };
    case "ready":
      return { text: "笔记", tone: "accent" };
    case "failed":
      return { text: "失败", tone: "error" };
    default:
      return { text: "原文", tone: "plain" };
  }
}

// ---------------------------------------------------------------- 学丞 course pages

export const XUECHENG_NAME = "学丞";

/** What a lesson is in Verbatim, as the course panel's list shows it; null before it is known. */
export function lessonStateLabel(state: LessonState): { text: string; tone: Tone } | null {
  switch (state) {
    case "unknown":
      return null;
    case "new":
      return { text: "未提交", tone: "plain" };
    case "failed":
      return { text: "转录失败", tone: "error" };
    case "in_library":
      return { text: "已在 Verbatim", tone: "accent" };
    case "sent":
      return { text: "已发送", tone: "accent" };
    case "unsupported":
      return { text: "不支持", tone: "plain" };
  }
}

/** `已发送 3 / 45，跳过 2，不支持 0` while a send runs; `正在核对 12 / 45` while looking lessons up. */
export function runProgressText(progress: RunProgress): string {
  if (progress.mode === "check") return `正在核对每节课 ${progress.done} / ${progress.total}`;
  return `已发送 ${progress.sent} / ${progress.total}，跳过 ${progress.skipped}，不支持 ${progress.unsupported}`;
}

/**
 * About how long one lesson takes to send: the pause the site is given before each video address
 * (1.5 s, `capture/xuecheng.ts`), then Verbatim's lookup and the import itself.
 */
export const SECONDS_PER_LESSON = 2.5;

/**
 * Asked of the person while lessons are being sent, since a closed page stops the sending, with
 * about how long the `lessons` still to go will take: seconds in tens below a minute, then whole
 * minutes. Lessons already in Verbatim go faster; it is an estimate and says so.
 */
export function keepPageOpen(lessons: number): string {
  const ask = "发送中别关这个页面。";
  if (!(lessons > 0)) return ask;
  const seconds = lessons * SECONDS_PER_LESSON;
  if (seconds < 50) return `${ask}还要约 ${Math.max(10, Math.ceil(seconds / 10) * 10)} 秒。`;
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `${ask}还要约${minutes === 2 ? "两" : ` ${minutes} `}分钟。`;
}

/**
 * How a job on a course page ended, as one message: its tone and text, and the server's or the
 * site's own reason when there is one. Null when there is nothing to say (a lookup that finished).
 */
export function runEndText(
  progress: RunProgress | null,
  end: RunEnd,
  single: boolean,
): { tone: "info" | "warn" | "error"; text: string; detail: string | null } | null {
  const sent = progress?.sent ?? 0;
  const check = progress?.mode !== "send";
  const sentSoFar = sent > 0 ? `已发 ${sent} 节。` : "";
  switch (end.kind) {
    case "done": {
      if (check || !progress) return null;
      if (single) {
        if (progress.sent > 0)
          return { tone: "info", text: "这节已经交给 Verbatim。", detail: null };
        if (progress.skipped > 0) {
          return { tone: "info", text: "这节已经在 Verbatim 里了。", detail: null };
        }
        return {
          tone: "warn",
          text: "这节没有能转录的视频，不支持。",
          detail: null,
        };
      }
      const unsupported = progress.unsupported > 0 ? `，${progress.unsupported} 节不支持` : "";
      return {
        tone: "info",
        text: `发送完了：新发 ${progress.sent} 节，${progress.skipped} 节已有${unsupported}。`,
        detail: progress.sent > 0 ? "现在可以关掉页面。" : null,
      };
    }
    case "stopped":
      return check
        ? null
        : {
            tone: "info",
            text: `已停下。${sentSoFar}再点一次接着发。`,
            detail: null,
          };
    case "limit":
      return {
        tone: "warn",
        text: `排队的视频到上限了，先停下。${sentSoFar}等前面转完再点一次。`,
        detail: end.message,
      };
    case "site":
      return { tone: "error", text: `${end.failure.message}${sentSoFar}`, detail: null };
    case "verbatim":
      return { tone: "error", text: `${end.message}${sentSoFar}`, detail: null };
  }
}

/** The launcher on a course page: what is under way, or 「转文字」. */
export function courseLauncherLabel(
  run: { phase: "listing" | "running" | "ended"; progress: RunProgress | null } | null,
  /** Said after 「转文字」 while nothing runs: a 圈子's 「2 门课」. */
  note: string | null = null,
): { text: string; tone: Tone } {
  if (!run || run.phase === "ended") {
    return { text: note ? `转文字 · ${note}` : "转文字", tone: "plain" };
  }
  if (run.phase === "listing" || !run.progress) return { text: "读取课程", tone: "busy" };
  if (run.progress.mode === "check") return { text: "核对中", tone: "busy" };
  return { text: `发送 ${run.progress.done}/${run.progress.total}`, tone: "busy" };
}

// ---------------------------------------------------------------- a Bilibili video's parts

/**
 * One part's state in the 选集 list. `before`: the part was in the library, and had not failed,
 * when this panel handed the parts over; once finished it says so instead of 「完成」.
 */
export function partStateLabel(
  video: Pick<VideoSummary, "transcript"> | null,
  before: boolean,
): { text: string; tone: Tone } {
  if (video === null) return { text: "未交", tone: "plain" };
  const t = video.transcript;
  switch (t.state) {
    case "queued":
      return { text: "排队中", tone: "busy" };
    case "fetching":
      return { text: "转录中", tone: "busy" };
    case "transcribing":
      return { text: `转录中 ${t.progress}%`, tone: "busy" };
    case "failed":
      return { text: "失败", tone: "error" };
    case "ready":
      return before ? { text: "原来就有", tone: "plain" } : { text: "完成", tone: "accent" };
  }
}

/**
 * How fast the server gets through a queue of parts, audio fetched and transcribed one after
 * another: about 15 times faster than they play (a 43-minute video took 96 seconds on its own).
 */
export const PARTS_SPEEDUP = 15;

/**
 * The 选集 view's headline: how many parts, and about how long those still queued or running will
 * take — left out when a part under way has no known length, and 「都转完了」 once all are done.
 */
export function partsHeadline(
  parts: readonly { durationMs: number | null; video: Pick<VideoSummary, "transcript"> | null }[],
): string {
  const total = `共 ${parts.length} 节`;
  let left = 0;
  let unknown = false;
  let running = 0;
  for (const part of parts) {
    const t = part.video?.transcript;
    if (!t || t.state === "ready" || t.state === "failed") continue;
    running++;
    if (part.durationMs === null) {
      unknown = true;
      continue;
    }
    left += t.state === "transcribing" ? part.durationMs * (1 - t.progress / 100) : part.durationMs;
  }
  if (running === 0) {
    const done = parts.every((part) => part.video?.transcript.state === "ready");
    return done ? `${total} · 都转完了` : total;
  }
  if (unknown) return total;
  const minutes = Math.max(1, Math.ceil(left / PARTS_SPEEDUP / 60_000));
  return `${total} · 约 ${minutes} 分钟转完`;
}
