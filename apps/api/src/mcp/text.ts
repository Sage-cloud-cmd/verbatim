import type {
  JobError,
  JobErrorCode,
  McpEtaBasis,
  McpNext,
  McpVideo,
  NotesState,
  Platform,
  TranscriptState,
  VideoDetail,
  VideoSummary,
} from "@verbatim/contract";
import { formatTimestamp, linkTimeMarks, timestampLink } from "@verbatim/core";

// Wording shared by the tools. Models read these lines, so they stay short, factual and Chinese.

export const platformLabel: Record<Platform, string> = {
  bilibili: "B 站",
  douyin: "抖音",
  xiaoe: "小鹅通",
  xuecheng: "学丞",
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
  asr_auth_failed: "语音识别服务拒绝了访问",
  asr_quota_exceeded: "语音识别的余额或免费额度不够了",
  asr_failed: "语音识别失败",
  llm_not_configured: "没有配置写笔记的模型",
  llm_auth_failed: "写笔记的模型拒绝了访问",
  llm_quota_exceeded: "写笔记的模型的余额或免费额度不够了",
  llm_failed: "写笔记的模型调用失败",
  timed_out: "处理超时",
  canceled: "已取消",
  internal: "服务器内部错误",
};

/** People read the label; models also get the code so they can reason about it. */
export function jobErrorText(error: JobError): string {
  const base = `${jobErrorLabel[error.code]}（${error.code}）`;
  return error.detail ? `${base}：${oneLine(error.detail)}` : base;
}

/**
 * The stage alone, without its percentage or failure reason: what a progress notification says,
 * because the client shows the percentage itself. That figure is the transcription's, so how much
 * of the audio has arrived, when the source says how big it is, is said in the words instead.
 */
export function transcriptStage(state: TranscriptState): string {
  switch (state.state) {
    case "queued":
      return state.position === null ? "排队中" : `排队中（第 ${state.position} 位）`;
    case "fetching":
      return state.progress ? `正在获取音频（已下载 ${state.progress}%）` : "正在获取音频";
    case "transcribing":
      return "转录中";
    case "ready":
      // The earlier transcript is there to read, but what was asked for last did not happen.
      return state.retryFailed ? "重新转录没有成功（之前的原文还在）" : "转录已完成";
    case "failed":
      return "转录失败";
  }
}

export function transcriptLabel(state: TranscriptState): string {
  const stage = transcriptStage(state);
  if (state.state === "transcribing") return `${stage} ${state.progress}%`;
  if (state.state === "failed") return `${stage}：${jobErrorText(state.error)}`;
  if (state.state === "ready" && state.retryFailed) {
    return `有之前的原文；最近一次重新转录没有成功：${jobErrorText(state.retryFailed)}`;
  }
  return stage;
}

/** The page where a person puts their own speech-recognition and notes services right. */
export function settingsLink(publicOrigin: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/settings`;
}

/**
 * The first thing a client that asked for progress is told: which video this is. A link that was
 * only just submitted has no title yet (the worker finds it), just its own address, which the
 * person has in front of them already.
 */
export function receivedText(
  video: Pick<VideoSummary, "title" | "sourceUrl" | "durationMs">,
): string {
  if (video.title === video.sourceUrl) return "已收到链接";
  const length = video.durationMs === null ? "" : `（时长 ${formatTimestamp(video.durationMs)}）`;
  return `已收到：《${oneLine(video.title)}》${length}`;
}

/**
 * How long is left, the way one would say it: tens of seconds up to a minute and a half, whole
 * minutes from there. Rounded up, so the wait is never promised shorter than measured.
 */
export function etaText(seconds: number): string {
  return seconds < 90 ? `${Math.ceil(seconds / 10) * 10} 秒` : `${Math.ceil(seconds / 60)} 分钟`;
}

/**
 * Why the server could not get a Douyin video itself, where the person can still hand the file
 * over: Douyin refused or could not be reached, or the video is not public. Not an image post
 * (`source_unsupported`): there is no video to save.
 */
const DOUYIN_NOT_FETCHED = new Set<JobErrorCode>(["download_failed", "source_unavailable"]);

/** What an estimate rests on, said with it so that nobody takes it for a promise. */
const basisNote: Record<Exclude<McpEtaBasis, "recheck">, string> = {
  progress: "按这个视频目前的转录进度估算",
  history: "按视频时长和最近的转录速度估算",
  default: "服务器上还没有可参考的转录记录，按保守速度估算",
  download: "按目前的下载进度估算，还没算下载完以后识别要的时间",
};

/** What the wait decided, as `awaitTranscript` reports it (`Held` without the video). */
export type Verdict = {
  next: McpNext;
  etaSeconds: number | null;
  etaBasis: McpEtaBasis | null;
  ageSeconds: number | null;
  serverStopping?: boolean;
  outOfTurn?: boolean;
};

/** Where the page of transcript in an answer stands (`PageInfo` in the contract). */
type Page = {
  returned_range: { to_seconds: number } | null;
  next_from_seconds: number | null;
  has_more: boolean;
  transcript_revision: number | null;
};

/**
 * The last line of an answer about a transcript: where it stands and the one thing to do next.
 * `page` is the page of transcript the answer carries above this line, when it carries one;
 * `soFar`, where the text recognised so far that a `later` answer carries above it stops.
 */
export function nextStepText(
  publicOrigin: string,
  video: Pick<VideoSummary, "id" | "platform" | "transcript" | "durationMs" | "notes"> & {
    transcribeAgain?: boolean;
    transcriptInfo?: VideoDetail["transcriptInfo"];
  },
  { next, etaSeconds, etaBasis, ageSeconds, serverStopping, outOfTurn }: Verdict,
  page: Page | null = null,
  soFar: { shownToMs: number; nextFromSeconds?: number | null } | null = null,
): string {
  const label = transcriptLabel(video.transcript);
  const again = `get_video_status（video_id: \`${video.id}\`）`;
  switch (next) {
    case "read": {
      const retried = video.transcript.state === "ready" ? video.transcript.retryFailed : undefined;
      if (retried) return retryFailedStep(publicOrigin, video, retried, page);
      const ask = "用户只发了链接没有提问，就告诉他转好了，问他要讲重点、出题还是看笔记。";
      if (!page) {
        return `下一步：用 get_transcript 读原文（video_id: \`${video.id}\`），然后回答用户的问题；${missingNote(video)}${ask}`;
      }
      if (!page.has_more) {
        const whole = gapCount(video) > 0 ? "上面是识别出来的全部原文" : "上面就是完整原文";
        return `下一步：${whole}，直接据此回答用户的问题；${missingNote(video)}${ask}`;
      }
      const end = formatTimestamp((page.returned_range?.to_seconds ?? 0) * 1000);
      const length = video.durationMs === null ? "" : `，全长 ${formatTimestamp(video.durationMs)}`;
      const notes = video.notes.state;
      const overview =
        notes === "ready"
          ? "想先看全貌用 get_video_notes；"
          : notes === "queued" || notes === "generating"
            ? "笔记生成后可用 get_video_notes 看全貌；"
            : "";
      return `下一步：上面只是原文的第一页（到 ${end}${length}），不要把它当成全文。${missingNote(video)}问题涉及后面的内容或整个视频时，用 get_transcript 接着读（video_id: \`${video.id}\`，from_seconds=${page.next_from_seconds}，expected_revision=${page.transcript_revision ?? "当前版本"}）；${overview}找具体内容用 search_videos（带 video_id）。没读完全文就回答时，要说明只依据到哪个时间点。${ask}`;
    }
    case "wait": {
      const eta =
        etaSeconds === null
          ? ""
          : `，${etaBasis === "download" ? "光下载" : ""}预计还要约 ${etaText(etaSeconds)}`;
      if (serverStopping) {
        // The server is restarting: a call now finds nobody there, and a client such as DeepTutor
        // then loses its connection for half a minute. Nothing more is called in this turn.
        return `还在处理：${label}${eta}。服务器正在重启（更新版本），这次没有接着等；视频不受影响，服务器回来后会接着转。下一步：这一轮不要再调用 Verbatim 的工具，告诉用户服务器正在更新，请他一分钟后再问；他回来后调用 ${again}。`;
      }
      return `还在处理：${label}${eta}。下一步：现在就再调用 ${again}，它会接着等并报告进度。`;
    }
    case "later": {
      // Always a number (see `Awaited` in the contract): the model repeats it and never makes one up.
      const wait = etaText(etaSeconds ?? 0);
      const back = `这一轮不要再等；他回来后调用 ${again}。`;
      // What is recognised already, or the transcript being replaced, is an answer the person can
      // have now, said for what it is.
      const readOn =
        soFar?.nextFromSeconds == null
          ? ""
          : `已识别的部分还有，要看后面的用 get_transcript 接着读（video_id: \`${video.id}\`，from_seconds=${soFar.nextFromSeconds}）；`;
      const meanwhile = soFar
        ? `上面是已经识别出来的前 ${formatTimestamp(soFar.shownToMs)}（不是完整原文）：用户的问题这部分能回答的，就先据此回答，并说明只依据到 ${formatTimestamp(soFar.shownToMs)}；${readOn}然后`
        : remaking(video)
          ? `之前那份原文还在，用户的问题可以先用 get_transcript 读它来回答（video_id: \`${video.id}\`）；然后`
          : "";
      if (etaBasis === "recheck") {
        const state = video.transcript;
        if (state.state === "queued") {
          // How long it has been queued is not known for a job put back in the queue (a worker
          // that went away), so only what the queue says now is said.
          const ahead =
            state.position !== null && state.position > 1
              ? `排在第 ${state.position} 位，前面还有 ${state.position - 1} 个视频`
              : "排在最前面，等正在转的视频空出位置就开始";
          return `还在排队：${ahead}，估不出什么时候轮到它。下一步：${meanwhile}告诉用户还在排队，请他大约 ${wait}后再来问，${back}`;
        }
        if (outOfTurn) {
          return `还在处理：${label}，这一轮等不到它转完了，估不出还要多久。下一步：${meanwhile}告诉用户还没转完，请他大约 ${wait}后再来问，${back}`;
        }
        const spent = ageSeconds === null ? "" : `已经用了约 ${etaText(ageSeconds)}，`;
        return `还在处理：${label}，${spent}比平时久，估不出还要多久。下一步：${meanwhile}告诉用户这次转得比平时慢，请他大约 ${wait}后再来问，${back}`;
      }
      const length =
        video.durationMs === null ? "" : `，视频时长 ${formatTimestamp(video.durationMs)}`;
      const note = etaBasis === null ? "" : `（${basisNote[etaBasis]}）`;
      if (etaBasis === "download") {
        return `还在处理：${label}${length}，光下载就还要约 ${wait}${note}。下一步：${meanwhile}告诉用户至少还要 ${wait}，请他到时候再来问，${back}`;
      }
      return `还在处理：${label}${length}，大约还要 ${wait}${note}。下一步：${meanwhile}告诉用户${soFar ? "全部转完" : ""}大约还要 ${wait}，请他到时候再来问，${back}`;
    }
    case "stalled":
      return `转录服务现在没有在运行，这个视频（${label}）不会被处理；它留在队列里，服务恢复后会自动转录，不用重新提交。下一步：告诉用户转录服务暂时停了，请他联系站长；这一轮不要再等，也不要重试。`;
    case "failed":
      return `${label}。${failedAdvice(publicOrigin, video)}`;
  }
}

/**
 * After a transcription asked for again did not finish (`ready.retryFailed`): the earlier
 * transcript is there and is read as usual, but the person asked for a new one and did not get
 * it, so that comes first, with why and what would make it work. Never "转好了".
 */
function retryFailedStep(
  publicOrigin: string,
  video: Pick<VideoSummary, "id" | "durationMs"> & {
    transcribeAgain?: boolean;
    transcriptInfo?: VideoDetail["transcriptInfo"];
  },
  error: JobError,
  page: Page | null,
): string {
  const told = `下一步：先告诉用户，最近一次重新转录没有成功（${jobErrorText(error)}）；${retryAgainAdvice(publicOrigin, error.code, video.transcribeAgain)}之前那份原文还在，没有被改动，`;
  if (!page) {
    return `${told}用 get_transcript 读它（video_id: \`${video.id}\`），据此回答用户的问题。`;
  }
  if (!page.has_more) {
    const whole = gapCount(video) > 0 ? "就是上面这份原文" : "就是上面这份完整原文";
    return `${told}${whole}，据此回答用户的问题；${missingNote(video)}`.replace(/；$/, "。");
  }
  const end = formatTimestamp((page.returned_range?.to_seconds ?? 0) * 1000);
  const length = video.durationMs === null ? "" : `，全长 ${formatTimestamp(video.durationMs)}`;
  return `${told}上面是它的第一页（到 ${end}${length}），不是全文；问题涉及后面的内容时用 get_transcript 接着读（video_id: \`${video.id}\`，from_seconds=${page.next_from_seconds}，expected_revision=${page.transcript_revision ?? "当前版本"}）。没读完全文就回答时，要说明只依据到哪个时间点。`;
}

/** How many stretches with sound the transcript has no text for. */
function gapCount(video: { transcriptInfo?: VideoDetail["transcriptInfo"] }): number {
  return video.transcriptInfo?.gaps?.length ?? 0;
}

/**
 * For a next step about a transcript with missing stretches: they are not to be read as the
 * video saying nothing there, nor the text as all there is. Empty when nothing is missing.
 */
function missingNote(video: { transcriptInfo?: VideoDetail["transcriptInfo"] }): string {
  const count = gapCount(video);
  return count === 0
    ? ""
    : `注意有 ${count} 段没识别出来（原文开头写了是哪几段）：问到那几段时要告诉用户那里没有文字，不要说视频里没讲；`;
}

/**
 * Whether asking for the same transcription again can get anywhere, by why it failed. This only
 * words the advice: what the library accepts for a retry is the library's business, unchanged.
 * `needs_fix`: not until the person's speech-recognition service is put right. `no_use`: the
 * source itself is the obstacle.
 */
const retryOutlook: Record<JobErrorCode, "may_help" | "needs_fix" | "no_use"> = {
  source_unavailable: "no_use",
  source_unsupported: "no_use",
  media_too_long: "no_use",
  media_too_large: "no_use",
  download_failed: "may_help",
  asr_not_configured: "needs_fix",
  asr_auth_failed: "needs_fix",
  asr_quota_exceeded: "needs_fix",
  asr_failed: "may_help",
  llm_not_configured: "may_help",
  llm_auth_failed: "may_help",
  llm_quota_exceeded: "may_help",
  llm_failed: "may_help",
  timed_out: "may_help",
  canceled: "may_help",
  internal: "may_help",
};

/**
 * What to do about a transcription that failed: always explain why, and say plainly whether a
 * retry is worth asking for. `transcribeAgain` (known for a video read in full) is whether the
 * server can get the audio again at all.
 */
/**
 * What to say about transcribing a video again after an attempt failed with `code`, as one clause
 * ending in "；": put the service right first (with where), or that another try may work, or that
 * it cannot.
 */
export function retryAgainAdvice(
  publicOrigin: string,
  code: JobErrorCode,
  transcribeAgain: boolean | undefined,
): string {
  if (transcribeAgain === false) {
    return "服务器上已经没有这个视频的音频，也抓不到它的来源，不能直接再转一次；";
  }
  switch (retryOutlook[code]) {
    case "no_use":
      return "原样再试不会成功，不要调用 retry_transcription；";
    case "needs_fix":
      return `要先在 Verbatim 设置里把语音识别服务配好（Key 有效、额度够）：${settingsLink(publicOrigin)}，配好之后用户要求时再调用 retry_transcription；`;
    case "may_help":
      return "这类失败再试一次可能成功，用户要求时才调用 retry_transcription；";
  }
}

export function failedAdvice(
  publicOrigin: string,
  video: Pick<VideoSummary, "platform" | "transcript"> & { transcribeAgain?: boolean },
): string {
  const state = video.transcript;
  if (state.state !== "failed") return "下一步：向用户说明情况。";
  const code = state.error.code;
  if (video.platform === "douyin" && DOUYIN_NOT_FETCHED.has(code)) {
    return `下一步：向用户说明原因，再把交视频的两种办法都告诉他（电脑上的优先）：${onComputer(publicOrigin, "抖音视频页")}；在手机上，抖音里点「分享」→「保存本地」（作者关了下载就录屏），再调用 create_upload_link 给他一个上传链接。用户要求重试时才调用 retry_transcription。`;
  }
  switch (retryOutlook[code]) {
    case "no_use":
      return "下一步：向用户说明原因。原样重试不会成功，不要调用 retry_transcription。";
    case "needs_fix":
      return `下一步：向用户说明原因。解决之前重试还会失败，不要调用 retry_transcription：要先在 Verbatim 的设置里把语音识别服务配好（Key 有效、额度够）：${settingsLink(publicOrigin)}，自己处理不了就联系站长。`;
    case "may_help":
      return video.transcribeAgain === false
        ? `下一步：向用户说明原因。服务器上已经没有这个视频的音频，也抓不到它的来源，不能直接重试：${handOverAgain(publicOrigin, video.platform)}`
        : "下一步：向用户说明原因；这类失败再试一次可能成功，但只在用户要求时才调用 retry_transcription，不要自己反复重试。";
  }
}

/** The sites the Verbatim browser extension works on (its `PLATFORM_MATCHES`), by platform. */
const EXTENSION_SITES = new Set<Platform>(["bilibili", "douyin", "youtube", "xiaoe", "xuecheng"]);

/** Where the browser extension is installed, updated and connected. */
export function extensionLink(publicOrigin: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/connect/extension`;
}

/**
 * The way on a computer, for a video on one of the extension's sites: hand it over from its own
 * page, then ask again with the same link, which finds the video and waits for it. One clause.
 */
function onComputer(publicOrigin: string, page: string): string {
  return `在电脑上（推荐），请他用 Chrome 打开这个${page}，点页面右侧 Verbatim 的「转文字」（还没装 Verbatim 浏览器扩展就先打开 ${extensionLink(publicOrigin)} 按提示装好），交过去之后用同一个链接再调用一次 transcribe_video，它会找到这个视频并等它转完，不用去搜`;
}

/** How a person gets a video whose audio the server no longer has, and cannot fetch, back in. */
export function handOverAgain(publicOrigin: string, platform: Platform): string {
  return EXTENSION_SITES.has(platform)
    ? `${onComputer(publicOrigin, "视频的原页面")}；在手机上，请他连声音录屏，再调用 create_upload_link 给他一个上传链接。`
    : "请用户用 create_upload_link 再上传一次原文件（电脑、手机都能打开）。";
}

export function notesLabel(state: NotesState): string {
  switch (state.state) {
    case "waiting":
      return "笔记等转录完成后生成";
    case "unconfigured":
      return "没有配置写笔记的模型，不生成笔记";
    case "none":
      return "还没有笔记";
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

/**
 * The notes of a video whose transcript is ready, for a model deciding what to read: where they
 * stand and what to do about them. Notes that are on their way are never a reason to wait, and
 * never a reason to ask for them again.
 */
/**
 * Notes that failed for a reason only the person can put right (their notes model is missing, its
 * Key refused or out of credit): asking again changes nothing until then. The rest may simply
 * work the next time.
 */
const NOTES_NEED_FIX = new Set<JobErrorCode>([
  "llm_not_configured",
  "llm_auth_failed",
  "llm_quota_exceeded",
]);

export function notesAdvice(publicOrigin: string, state: NotesState): string {
  switch (state.state) {
    case "waiting":
      return "等转录完成后生成";
    case "unconfigured":
      return "没有配置写笔记的模型，不会生成笔记；直接用原文";
    case "none":
      return "还没有；直接用原文，用户要求时才调用 generate_video_notes";
    case "queued":
    case "generating":
      return "正在生成，不用等：现在直接用原文，过一会儿可用 get_video_notes 读；不要调用 generate_video_notes";
    case "ready":
      return `已生成${state.edited ? "（人工改过）" : ""}${state.stale ? "（转录更新过，可能过时）" : ""}，可用 get_video_notes 读（概览和时间目录）`;
    case "failed":
      return NOTES_NEED_FIX.has(state.error.code)
        ? `生成失败：${jobErrorText(state.error)}；不影响读原文。现在重试还会失败：要先在 Verbatim 设置里把写笔记的模型配好（Key 有效、额度够）：${settingsLink(publicOrigin)}，配好之后用户要求时再调用 generate_video_notes`
        : `生成失败：${jobErrorText(state.error)}；不影响读原文。这类失败再试一次可能成功，用户要求时才调用 generate_video_notes 重试`;
  }
}

export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The video a link to its page on this site names (`<origin>/videos/<id>`, as answers and the
 * website give them), and the moment `?t=` (milliseconds) points at; null for any other link.
 */
export function ownVideoLink(
  publicOrigin: string,
  url: string,
): { id: string; ms: number | null } | null {
  let link: URL;
  let home: URL;
  try {
    link = new URL(url);
    home = new URL(publicOrigin);
  } catch {
    return null;
  }
  // Hosts compare as `URL` writes them: lower case, default port left out.
  if (link.host !== home.host) return null;
  const path = /^\/videos\/([^/]+)\/?$/.exec(link.pathname)?.[1];
  if (!path) return null;
  let id: string;
  try {
    id = decodeURIComponent(path);
  } catch {
    return null;
  }
  const t = link.searchParams.get("t");
  const ms = t === null || t.trim() === "" ? Number.NaN : Number(t);
  return { id, ms: Number.isFinite(ms) && ms >= 0 ? Math.floor(ms) : null };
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
    series: video.series
      ? {
          series_id: video.series.id,
          title: video.series.title,
          index: video.series.index,
          total: video.series.total,
        }
      : null,
  };
}

/** What a link to a moment of a video needs: its page here, and its original. */
type Linkable = { id: string; platform: Platform; sourceUrl: string | null };

/**
 * A link that opens the video at `ms`: the original where the platform can jump to a time
 * (Bilibili, YouTube), else the video's page here (`?t=` in milliseconds, whole seconds), which
 * opens its transcript, and its player when there is one, at that moment. Douyin, 小鹅通, 学丞,
 * public links and uploads cannot be opened at a time anywhere else, so every timestamp an answer
 * shows can still be followed, and the original's plain page is never passed off as the moment.
 */
export function momentLink(origin: string, video: Linkable, ms: number): string {
  if (video.platform === "bilibili" || video.platform === "youtube") {
    try {
      const link = timestampLink(video.platform, video.sourceUrl, ms);
      if (link) return link;
    } catch {
      // A source address that is not a URL: the page here still opens the moment.
    }
  }
  return `${detailLink(origin, video.id)}?t=${Math.max(0, Math.floor(ms / 1000)) * 1000}`;
}

/** `[mm:ss](link)`, the way every answer writes a moment of a video. */
export function stamp(origin: string, video: Linkable, ms: number): string {
  return `[${formatTimestamp(ms)}](${momentLink(origin, video, ms)})`;
}

/**
 * Turns the notes' bare `[mm:ss]` / `[h:mm:ss]` markers and `[mm:ss ~ mm:ss]` ranges into links to
 * that moment of the video (a range to where it starts), as `momentLink` makes them.
 */
export function linkTimestamps(origin: string, markdown: string, video: Linkable): string {
  return linkTimeMarks(markdown, (ms) => momentLink(origin, video, ms));
}

/** 小鹅通 or YouTube: hosts the server cannot fetch; their videos arrive through the extension. */
export function extensionOnlyPlatform(url: string): "xiaoe" | "youtube" | null {
  const site = extensionSite(url);
  return site === "xiaoe" || site === "youtube" ? site : null;
}

/** b23.tv and v.douyin.com: links that name no video until they are followed over the network. */
export function isShortLink(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "b23.tv" || host === "www.b23.tv" || host === "v.douyin.com";
  } catch {
    return false;
  }
}

/**
 * A short link that led to no video. Mostly the server could not follow it just then; it is not
 * a source the server cannot fetch, so nobody is sent to record their screen over it.
 */
export const SHORT_LINK_HINT =
  "这个短链接刚才没能解析出视频：多半是服务器一时没连上（短链接要先联网跳转），也可能它指向的不是单个视频。下一步：现在再调用一次 transcribe_video 试试；还是不行，就请用户在 App 或浏览器里打开这个视频，把完整的视频链接复制发来。不用让用户录屏或上传。";

/**
 * The per-person limit on transcriptions going at once was reached: which limit, and what is
 * taking the places, so the model can tell the user instead of a bare "try later".
 */
export function activeLimitText(active: readonly VideoSummary[]): string {
  if (active.length === 0) {
    return '同时转录的视频到了上限（每人排队和正在转的加在一起有上限），这个视频没有提交。下一步：用 list_videos（category: "active"）看还有哪些在转，等其中一个转完再提交；不要现在重试。';
  }
  return [
    `同时转录的视频到了上限（每人排队和正在转的加在一起有上限，现在有 ${active.length} 个），这个视频没有提交。正在占着名额的：`,
    ...active.map((video) => `- 《${oneLine(video.title)}》${transcriptLabel(video.transcript)}`),
    '下一步：告诉用户上面这些还在转，等其中一个转完再把链接发来；之后想看进度用 list_videos（category: "active"）。不要现在重试。',
  ].join("\n");
}

/** What to do with a link the server cannot fetch, when the library does not have it yet. */
export function cannotFetchHint(publicOrigin: string, platform: "xiaoe" | "youtube"): string {
  const page =
    platform === "xiaoe"
      ? "小鹅通课程的播放页（扩展认的是 …h5.xet.pomoho.com 上的页面）"
      : "YouTube 视频页";
  return [
    `服务器抓不到${platformLabel[platform]}的视频，库里也还没有这个视频。下一步：把下面两种办法都告诉用户，电脑上的优先，他按自己手边的设备选：`,
    `- ${onComputer(publicOrigin, page)}。`,
    "- 在手机或平板上：请他把视频连声音一起录屏，然后调用 create_upload_link（分享文字里有标题就作为 title 传入），把返回的 url 原样发给他打开上传；他说传好后用 get_upload_link 等这个视频。",
  ].join("\n");
}

/** Which of the extension's sites a link is on, by its host; null for any other site. */
function extensionSite(url: string): Platform | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (under("bilibili.com") || host === "b23.tv") return "bilibili";
  if (under("douyin.com") || under("iesdouyin.com")) return "douyin";
  if (under("youtube.com") || host === "youtu.be") return "youtube";
  if (under("xet.pomoho.com") || under("xiaoe-tech.com") || under("xiaoeknow.com")) return "xiaoe";
  if (under("ixuecheng.cn")) return "xuecheng";
  return null;
}

/**
 * What to do with a link the server could not take (`unsupported_source`): a page of one of the
 * extension's sites that is not one video, a 学丞 course page (the extension hands courses over),
 * or a site Verbatim has no way into, where the file itself is the way.
 */
export function unsupportedHint(publicOrigin: string, url: string): string {
  const site = extensionSite(url);
  if (site === "xuecheng") {
    return `服务器不能直接抓学丞的课程页面。下一步：告诉用户，在电脑上（推荐）用 Chrome 打开这门课，点页面上 Verbatim 的「转录整门课」，或进到某一节点「转录这节」（还没装 Verbatim 浏览器扩展就先打开 ${extensionLink(publicOrigin)} 按提示装好），交过去之后用 list_videos 找到这些课；在手机上，把要转的那一节连声音录屏，再调用 create_upload_link 给他一个上传链接。`;
  }
  if (site === "bilibili" || site === "douyin") {
    const which = site === "bilibili" ? " B 站" : "抖音";
    return `这个${which}链接不是单个视频的页面（比如主页、合集或搜索页），服务器认不出要转哪一个。下一步：请用户打开要转的那一个视频，把它的链接或 App 里的分享文字发来，再调用 transcribe_video。`;
  }
  return "服务器抓不到这个链接：它能直接抓的是 B 站视频、抖音作品、学丞的课程视频和公开的音视频文件链接；Verbatim 浏览器扩展也只支持 B 站、抖音、YouTube、小鹅通和学丞，这个网站不在其中。下一步：请用户把这个视频下载下来（下载不了就连声音录屏），再调用 create_upload_link 给他一个上传链接，电脑、手机都能打开。";
}

/** The page a person opens to upload through a link; the code stays in the fragment. */
export function uploadLinkUrl(publicOrigin: string, code: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/u#${code}`;
}

/** Stretches named in a line, the first few of them, and how many there are in all. */
const GAPS_NAMED = 10;

/** What `provenance` says beyond the kind of text and its voices, one line each. */
export function howMade(video: VideoDetail): string[] {
  const info = video.transcriptInfo;
  const lines: string[] = [];
  if (info?.backupBecause) {
    // A backup that took over some chunks only is named with the primary ("a + b"), and its
    // reason says which stretches it made.
    // Where the backup took over, it may have recognised nothing either (the reason then says
    // so), so a partial one is not said to have made those stretches.
    const partly = info.engine?.includes(" + ") === true;
    const who = partly ? "有几段由兜底那家补上" : "这次全部由兜底那家转写";
    lines.push(`${who}：${oneLine(info.backupBecause)}。`);
  }
  const gaps = info?.gaps ?? [];
  if (gaps.length > 0) {
    const named = gaps
      .slice(0, GAPS_NAMED)
      .map((gap) => `${formatTimestamp(gap.startMs)}–${formatTimestamp(gap.endMs)}`);
    const more = gaps.length > GAPS_NAMED ? `等共 ${gaps.length} 段` : "";
    lines.push(
      `这几段没识别出来：${named.join("、")}${more}，原文里没有这些时间的内容，不要当成没讲话。`,
    );
  }
  const retried = video.transcript.state === "ready" ? video.transcript.retryFailed : undefined;
  if (retried) {
    lines.push(
      `最近一次重新转录没有成功：${jobErrorText(retried)}；下面是之前那份原文，没有被改动。`,
    );
  }
  if (remaking(video)) {
    lines.push("这个视频正在重新转录：下面是之前那份原文，新的一版转好后会换掉它，版本号会变。");
  }
  return lines;
}

/** Being transcribed again while an earlier transcript is there to read. */
export function remaking(video: {
  transcript: TranscriptState;
  transcriptInfo?: VideoDetail["transcriptInfo"] | undefined;
}): boolean {
  const state = video.transcript.state;
  return (
    video.transcriptInfo != null &&
    (state === "queued" || state === "fetching" || state === "transcribing")
  );
}
