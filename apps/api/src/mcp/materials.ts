import type { Segment, TranscriptPage, VideoDetail } from "@verbatim/contract";
import { DomainError, findTimeMarks, formatTimestamp } from "@verbatim/core";
import { ToolFailure } from "./errors";
import { seriesPlaceText } from "./series";
import {
  detailLink,
  failedAdvice,
  howMade,
  jobErrorText,
  linkTimestamps,
  momentLink,
  notesAdvice,
  notesLabel,
  oneLine,
  remaking,
  retryAgainAdvice,
  stamp,
  toMcpVideo,
  transcriptLabel,
} from "./text";
import type { ToolContext, ToolInput, ToolResult } from "./tools";

export function revisionChanged(): ToolFailure {
  return new ToolFailure(
    "转录版本已变化，不能拼接新旧原文。请重新读取 get_video_context 或从所需范围重新调用 get_transcript；后续页传 expected_revision=transcript_revision。",
  );
}

/** Pin every storage page to the same saved transcript and reject incomplete traversal. */
export async function readySegments(
  ctx: ToolContext,
  video: VideoDetail,
  range: { fromMs?: number; toMs?: number } = {},
): Promise<Segment[]> {
  const segments: Segment[] = [];
  const revision = video.transcriptInfo?.revision;
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    let result: TranscriptPage;
    try {
      result = await ctx.library.transcript(ctx.userId, video.id, {
        cursor,
        limit: 1000,
        expectedRevision: revision,
        ...range,
      });
    } catch (error) {
      if (error instanceof DomainError && error.code === "conflict") throw revisionChanged();
      throw error;
    }
    if (revision !== undefined && result.revision !== undefined && result.revision !== revision)
      throw revisionChanged();
    segments.push(...result.segments);
    if (result.nextCursor === null) {
      if ((await ctx.library.getVideo(ctx.userId, video.id)).transcriptInfo?.revision !== revision)
        throw revisionChanged();
      return segments;
    }
    if (seen.has(result.nextCursor) || result.nextCursor === cursor || result.segments.length === 0)
      break;
    seen.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  throw new ToolFailure(
    "原文分页未能完整读取，已停止以避免误报全文读完。请缩小时间范围后重新读取；若仍失败，请检查服务器分页。",
  );
}

function seconds(time: string): number {
  return time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}

export async function videoContext(
  ctx: ToolContext,
  input: ToolInput<"get_video_context">,
): Promise<ToolResult<"get_video_context">> {
  const video = await ctx.library.getVideo(ctx.userId, input.video_id);
  let notes = null;
  try {
    notes = await ctx.library.notes(ctx.userId, video.id);
  } catch (error) {
    if (!(error instanceof DomainError) || !["not_found", "conflict"].includes(error.code))
      throw error;
  }
  if (
    (await ctx.library.getVideo(ctx.userId, video.id)).transcriptInfo?.revision !==
    video.transcriptInfo?.revision
  )
    throw revisionChanged();
  const chapters: ToolResult<"get_video_context">["structured"]["chapters"] = [];
  let used = 0;
  let chaptersTruncated = false;
  for (const heading of notes?.markdown.match(/^#{2,6}\s+.+$/gm) ?? []) {
    const mark = findTimeMarks(heading)[0];
    if (!mark) continue;
    const end = mark.end === null ? null : seconds(mark.end);
    if (end !== null && end <= mark.startMs / 1000) continue;
    const title = oneLine(heading.slice(heading.indexOf(" ") + 1, mark.index));
    if (chapters.length >= 50 || used + title.length + 40 > input.max_chars / 2) {
      chaptersTruncated = true;
      continue;
    }
    used += title.length + 40;
    chapters.push({
      title,
      start_seconds: mark.startMs / 1000,
      end_seconds: end,
      link: momentLink(ctx.publicOrigin, video, mark.startMs),
    });
  }
  const markdown = notes ? linkTimestamps(ctx.publicOrigin, notes.markdown, video) : null;
  const budget = Math.max(0, input.max_chars - used);
  const preview = markdown?.slice(0, budget) ?? null;
  const nextActions =
    video.transcript.state === "ready"
      ? [
          "用 get_transcript 按目录时间区间核对原文；翻页携带 expected_revision。",
          "用 search_videos(video_id=...) 定位关键词原文。",
        ]
      : [
          video.transcript.state === "failed"
            ? failedAdvice(ctx.publicOrigin, video).replace(/^下一步：/, "")
            : remaking(video)
              ? "正在重新转录：之前的原文照常可用 get_transcript 读（转好后版本号会变）；要等新的一版就调用 get_video_status。"
              : "调用 get_video_status：它会等待转录并报告进度，然后按返回的 next 做。",
        ];
  // Notes are only ever written from a ready transcript; what to do about them follows from where
  // they stand, so that notes on their way are neither waited for nor asked for again.
  const writing = video.notes.state === "queued" || video.notes.state === "generating";
  if (video.transcript.state === "ready") {
    if (!notes) nextActions.push(`笔记：${notesAdvice(ctx.publicOrigin, video.notes)}。`);
    else if (writing) {
      nextActions.push("新版笔记正在生成，下面是上一版；不要调用 generate_video_notes。");
    }
  }
  const retried = video.transcript.state === "ready" ? video.transcript.retryFailed : undefined;
  if (retried) {
    nextActions.unshift(
      `最近一次重新转录没有成功（${jobErrorText(retried)}）；${retryAgainAdvice(ctx.publicOrigin, retried.code, video.transcribeAgain)}之前那份原文还在，照常读。`,
    );
  }
  if (notes?.stale) nextActions.push("笔记过时，事实以当前转录原文为准。");
  if (markdown !== preview) nextActions.push("笔记预览被截短，用 get_video_notes 读取完整笔记。");
  const structured = {
    video: toMcpVideo(video),
    detail_url: detailLink(ctx.publicOrigin, video.id),
    language: video.language,
    can_retry_transcription: video.transcribeAgain,
    transcript_info: video.transcriptInfo
      ? {
          origin: video.transcriptInfo.origin,
          engine: video.transcriptInfo.engine,
          revision: video.transcriptInfo.revision,
          segment_count: video.transcriptInfo.segmentCount,
          updated_at: video.transcriptInfo.updatedAt ?? null,
          speakers_pending: video.transcriptInfo.speakersPending === true,
        }
      : null,
    notes: notes
      ? {
          markdown: preview ?? "",
          revision: notes.revision,
          edited: notes.edited,
          stale: notes.stale,
          model: notes.model,
          updated_at: notes.updatedAt,
          truncated: markdown !== preview,
        }
      : null,
    chapters,
    chapters_truncated: chaptersTruncated,
    next_actions: nextActions,
  };
  const missing = video.transcriptInfo?.speakersMissing;
  const place = seriesPlaceText(video);
  const lines = [
    `# ${oneLine(video.title)}`,
    `video_id: ${video.id} · ${transcriptLabel(video.transcript)} · ${notesLabel(video.notes)}`,
    `详情：${structured.detail_url}`,
    ...(place ? [`属于${place}；整套课的概览和各节目录用 get_series 看。`] : []),
    `原文来源：${video.transcriptInfo?.origin ?? "尚无转录"}；版本：${video.transcriptInfo?.revision ?? "无"}；语言：${video.language ?? "未知"}${video.transcriptInfo?.speakersPending ? "；说话人还在区分，一两分钟内补上，届时版本会变" : ""}`,
    ...(missing ? [`没有分出说话人：${oneLine(missing)}。`] : []),
    ...howMade(video).filter((line) => !line.startsWith("最近一次重新转录")),
    "",
    "AI 笔记仅作概览和目录；事实、数字、说话人身份与引用请核对原文。",
    "",
  ];
  if (chapters.length)
    lines.push(
      "## 时间目录",
      // As the notes write a section's range, linked to where it starts.
      ...chapters.map((c) => {
        const start = c.start_seconds * 1000;
        const range =
          c.end_seconds === null
            ? stamp(ctx.publicOrigin, video, start)
            : `[${formatTimestamp(start)} ~ ${formatTimestamp(c.end_seconds * 1000)}](${momentLink(ctx.publicOrigin, video, start)})`;
        return `- ${range} ${c.title}`;
      }),
      "",
    );
  if (chaptersTruncated) lines.push("目录已截短，完整目录见 get_video_notes。");
  if (preview) lines.push("## 笔记预览", preview, "");
  lines.push("## 下一步", ...nextActions.map((a) => `- ${a}`));
  return { text: lines.join("\n"), structured };
}
