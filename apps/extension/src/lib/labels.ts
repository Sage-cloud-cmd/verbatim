import type { JobError, NotesState, TranscriptState, VideoSummary } from "@verbatim/contract";
import { describeJobError } from "@verbatim/core";
import type { VideoPage } from "../capture/pages";
import type { TabState } from "./messages";

// Every status line the popup, the in-page panel and the launcher show, in one place. Job failures
// use the website's own wording (`describeJobError`).

export type Tone = "plain" | "busy" | "accent" | "error";

export function transcriptStatus(state: TranscriptState): string {
  switch (state.state) {
    case "queued":
      return state.position === null ? "排队中" : `排队中（第 ${state.position} 位）`;
    case "fetching":
      return "正在获取音频";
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
      return "没有配置 LLM，不生成笔记";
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

/** `转录失败：语音识别的 Key 无效或已过期` */
export function failureText(what: "转录" | "笔记生成", error: JobError): string {
  return `${what}失败：${describeJobError(error.code)}`;
}

/**
 * Why a failed video has no 「重新转录」 in the panel: the server has no audio for it any more
 * (`VideoDetail.transcribeAgain` is false). Only the website can delete the video so that it can
 * be handed over again.
 */
export const NO_AUDIO_HINT =
  "服务器上已经没有这个视频的音频了，这里没法重新转录。到 Verbatim 网站删除这个视频后，可以在这里重新交给 Verbatim。";

/** What importing reads from each platform, shown before the person hands a page over. */
export function importHint(platform: VideoPage["platform"]): string {
  switch (platform) {
    case "youtube":
      return "会读取这个视频的字幕交给 Verbatim。";
    case "bilibili":
      return "有字幕就直接用字幕，没有就由服务器转录音频。";
    case "douyin":
      return "会把页面加载的音频交给 Verbatim 转录。";
    case "xiaoe":
      return "会把页面加载的课程音频交给 Verbatim 转录。";
  }
}

/** The few characters on the in-page launcher, from what the page's lookup said. */
export function launcherLabel(state: TabState): { text: string; tone: Tone } {
  if (!state.paired || state.problemCode === "unauthorized") return { text: "连接", tone: "plain" };
  if (state.problem) return { text: "连不上", tone: "error" };
  const video = state.video;
  if (!video) return { text: state.importing ? "提交中" : "转文字", tone: "plain" };
  const t = video.transcript;
  switch (t.state) {
    case "queued":
      return { text: "排队", tone: "busy" };
    case "fetching":
      return { text: "获取音频", tone: "busy" };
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
