import type {
  JobError,
  JobErrorCode,
  McpVideo,
  NotesState,
  Platform,
  TranscriptState,
  VideoSummary,
} from "@verbatim/contract";
import { formatTimestamp, linkTimeMarks, timestampLink } from "@verbatim/core";

// Wording shared by the tools. Models read these lines, so they stay short, factual and Chinese.

export const platformLabel: Record<Platform, string> = {
  bilibili: "B 站",
  douyin: "抖音",
  xiaoe: "小鹅通",
  youtube: "YouTube",
  web: "网络媒体",
  upload: "本地上传",
};

const jobErrorLabel: Record<JobErrorCode, string> = {
  source_unavailable: "来源不可用（视频被删、链接过期或需要登录）",
  source_unsupported: "不支持这个来源",
  media_too_long: "视频超过时长上限",
  media_too_large: "文件超过大小上限",
  download_failed: "下载失败",
  asr_not_configured: "没有配置语音识别服务",
  asr_auth_failed: "语音识别的 Key 无效",
  asr_quota_exceeded: "语音识别额度用完了",
  asr_failed: "语音识别失败",
  sponsor_quota_exceeded:
    "这个月用站点提供的 Key 转录的额度用完了（下个月恢复，或请用户在 Verbatim 设置里填自己的 Key）",
  llm_not_configured: "没有配置 LLM",
  llm_auth_failed: "LLM 的 Key 无效",
  llm_quota_exceeded: "LLM 额度用完了",
  llm_failed: "LLM 调用失败",
  timed_out: "处理超时",
  canceled: "已取消",
  internal: "服务器内部错误",
};

/** People read the label; models also get the code so they can reason about it. */
export function jobErrorText(error: JobError): string {
  const base = `${jobErrorLabel[error.code]}（${error.code}）`;
  return error.detail ? `${base}：${oneLine(error.detail)}` : base;
}

export function transcriptLabel(state: TranscriptState): string {
  switch (state.state) {
    case "queued":
      return state.position === null ? "排队中" : `排队中（第 ${state.position} 位）`;
    case "fetching":
      return "正在获取音频";
    case "transcribing":
      return `转录中 ${state.progress}%`;
    case "ready":
      return "转录已完成";
    case "failed":
      return `转录失败：${jobErrorText(state.error)}`;
  }
}

export function notesLabel(state: NotesState): string {
  switch (state.state) {
    case "waiting":
      return "笔记等转录完成后生成";
    case "unconfigured":
      return "没有配置 LLM，不生成笔记";
    case "none":
      return "还没有笔记，可以在详情页生成";
    case "queued":
      return "笔记排队中";
    case "generating":
      return `笔记生成中 ${state.progress}%`;
    case "ready":
      return `有 AI 笔记${state.edited ? "（人工改过）" : ""}${state.stale ? "（转录更新过，笔记可能过时）" : ""}`;
    case "failed":
      return `笔记生成失败：${jobErrorText(state.error)}`;
  }
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function detailLink(publicOrigin: string, videoId: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/videos/${encodeURIComponent(videoId)}`;
}

export function toMcpVideo(video: VideoSummary): McpVideo {
  return {
    video_id: video.id,
    title: video.title,
    platform: video.platform,
    source_url: video.sourceUrl,
    duration_seconds: video.durationMs === null ? null : video.durationMs / 1000,
    created_at: video.createdAt,
    transcribed_at: video.transcribedAt ?? null,
    transcript: video.transcript,
    notes: video.notes,
  };
}

type Linkable = { platform: Platform; sourceUrl: string | null };

/**
 * A link that opens the original video at `ms`, or null when the platform cannot jump to a time.
 * `timestampLink` falls back to the plain page for such platforms; the contract wants plain
 * `[mm:ss]` there, so a link that would not jump is dropped rather than shown as if it did.
 */
export function momentLink(video: Linkable, ms: number): string | null {
  if (video.platform !== "bilibili" && video.platform !== "youtube") return null;
  try {
    return timestampLink(video.platform, video.sourceUrl, ms);
  } catch {
    return null;
  }
}

export function stamp(video: Linkable, ms: number): string {
  const label = `[${formatTimestamp(ms)}]`;
  const link = momentLink(video, ms);
  return link ? `${label}(${link})` : label;
}

/**
 * Turns the notes' bare `[mm:ss]` / `[h:mm:ss]` markers and `[mm:ss ~ mm:ss]` ranges into links
 * back to the original video (a range to where it starts), where the platform can jump to a time.
 */
export function linkTimestamps(markdown: string, video: Linkable): string {
  return linkTimeMarks(markdown, (ms) => momentLink(video, ms));
}

/** Hosts the server cannot fetch; their videos arrive through the browser extension. */
export function extensionOnlyPlatform(url: string): Platform | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (under("douyin.com") || under("iesdouyin.com")) return "douyin";
  if (under("xet.pomoho.com") || under("xiaoe-tech.com") || under("xiaoeknow.com")) return "xiaoe";
  if (under("youtube.com") || host === "youtu.be") return "youtube";
  return null;
}

/** What to do with a link the server cannot fetch, when the library does not have it yet. */
export function cannotFetchHint(platform: Platform): string {
  const keep =
    platform === "douyin"
      ? "先把视频保存到手机（抖音：分享 → 保存本地）"
      : "先把视频连声音一起录屏";
  return [
    `服务器抓不到${platformLabel[platform]}的视频，库里也还没有这个视频。不确定用户在用什么设备就先问一句。`,
    `- 在手机或平板上：请用户${keep}，然后调用 create_upload_link（分享文字里有标题就作为 title 传入），把返回的 url 原样发给用户打开上传；用户说传好后用 get_upload_link 找到视频。`,
    "- 在电脑上：请用户在浏览器里打开这个视频页面，点 Verbatim 扩展的「交给 Verbatim」；导入后可以用 search_videos 或 list_videos 找到它。",
  ].join("\n");
}

/** The page a person opens to upload through a link; the code stays in the fragment. */
export function uploadLinkUrl(publicOrigin: string, code: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/u#${code}`;
}
