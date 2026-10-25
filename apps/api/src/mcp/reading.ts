import { MCP_PAGE_CHARS, type VideoDetail } from "@verbatim/contract";
import { formatTimestamp, groupParagraphs, type Paragraph, speakerLabel } from "@verbatim/core";
import { ToolFailure } from "./errors";
import { readySegments } from "./materials";
import { howMade, momentLink, oneLine, stamp } from "./text";
import type { ToolContext, ToolOutput } from "./tools";
import { transcriptPage } from "./transcript-page";

/** One page of a ready transcript: the text a model reads, and the same page as `get_transcript` structures it. */
export type Reading = { text: string; structured: ToolOutput<"get_transcript"> };

/** Where a page stands, without its words (`PageInfo` in the contract). */
export type PageInfo = NonNullable<ToolOutput<"get_video_status">["transcript"]>;

/** What kind of text this is and what to keep in mind reading it; one line at the top of a page. */
function voices(video: VideoDetail, speakers: boolean): string {
  const info = video.transcriptInfo;
  const kind = info?.origin === "platform_subtitles" ? "平台字幕原文" : "语音识别原文";
  if (speakers) {
    return `${kind}：说话人按声音区分并编号，编号不代表身份，谁是主持人、谁是嘉宾要结合上下文判断；专名和术语可能有同音错字。`;
  }
  if (info?.speakersPending) {
    return `${kind}：说话人还在区分，一两分钟内补上，届时转录版本会变；需要分清是谁说的就到时重读，不需要就直接用。专名和术语可能有同音错字。`;
  }
  if (info?.speakersMissing) {
    return `${kind}：没有分出说话人（${oneLine(info.speakersMissing)}），专名和术语可能有同音错字。`;
  }
  return `${kind}：没有标注说话人，专名和术语可能有同音错字。`;
}

/**
 * The lines at the top of every page of a transcript: what kind of text it is, and what its reader
 * must know about how it was made: that the backup recognizer made it and why, the minutes with
 * sound that have no text, and a later attempt to make it again that failed.
 */
export function provenance(video: VideoDetail, speakers: boolean): string {
  return [voices(video, speakers), ...howMade(video)].join("\n");
}

/**
 * Reads one page of a ready transcript, pinned to the revision `video` was read at. The page
 * opens at `fromMs`, stops near `maxChars` and says where the next one starts; a transcript that
 * changes while it is read is a `ToolFailure`, never two revisions spliced.
 */
export async function readTranscript(
  ctx: ToolContext,
  video: VideoDetail,
  range: { fromMs: number; toMs?: number | undefined; maxChars: number },
): Promise<Reading> {
  const all = groupParagraphs(await readySegments(ctx, video));
  const render = (p: Paragraph) =>
    `${stamp(ctx.publicOrigin, video, p.startMs)} ${p.speaker === undefined ? "" : `${speakerLabel(p.speaker)}：`}${p.text}`;
  const about = provenance(
    video,
    all.some((p) => p.speaker !== undefined),
  );
  const header = (startMs: number) =>
    `# ${oneLine(video.title)} — 原文（从 ${formatTimestamp(startMs)} 起）\n\n${about}\n\n`;
  const page = transcriptPage({
    paragraphs: all,
    fromMs: range.fromMs,
    toMs: range.toMs,
    maxChars: range.maxChars,
    usedChars: header(range.fromMs).length,
    render,
  });
  const nextFromSeconds = page.nextFromMs === null ? null : page.nextFromMs / 1000;
  const revision = video.transcriptInfo?.revision ?? null;
  const structured = {
    video_id: video.id,
    title: video.title,
    paragraphs: page.paragraphs.map((p) => ({
      start_seconds: p.startMs / 1000,
      end_seconds: p.endMs / 1000,
      text: p.text,
      ...(p.speaker === undefined ? {} : { speaker: p.speaker }),
      link: momentLink(ctx.publicOrigin, video, p.startMs),
    })),
    next_from_seconds: nextFromSeconds,
    transcript_revision: revision,
    origin: video.transcriptInfo?.origin ?? null,
    has_more: nextFromSeconds !== null,
    complete: nextFromSeconds === null,
    returned_range: page.paragraphs.length
      ? {
          from_seconds: (page.paragraphs[0]?.startMs ?? 0) / 1000,
          to_seconds: Math.max(...page.paragraphs.map((p) => p.endMs)) / 1000,
        }
      : null,
    speakers_pending: video.transcriptInfo?.speakersPending === true,
  };
  const first = page.paragraphs[0];
  if (!first) {
    return { text: `「${oneLine(video.title)}」在这个范围里没有可读的原文。`, structured };
  }
  const footer =
    nextFromSeconds === null
      ? range.toMs === undefined
        ? "（已到结尾）"
        : "（已到 to_seconds）"
      : `（未完）下一页：from_seconds=${nextFromSeconds}，expected_revision=${revision ?? "当前版本"}`;
  const text = `${header(first.startMs)}${page.paragraphs.map(render).join("\n\n")}\n\n${footer}`;
  return { text, structured };
}

/**
 * The first page, for an answer that says the transcript is ready: what `get_transcript` would
 * give for the same video with its defaults, so the model can answer without another call. Null
 * when there is nothing to show or the transcript changed under the read (speakers arriving just
 * then): the answer then points to `get_transcript` instead of failing a transcript that is ready.
 */
export async function firstPage(ctx: ToolContext, video: VideoDetail): Promise<Reading | null> {
  try {
    const reading = await readTranscript(ctx, video, { fromMs: 0, maxChars: MCP_PAGE_CHARS });
    return reading.structured.returned_range === null ? null : reading;
  } catch (error) {
    if (error instanceof ToolFailure) return null;
    throw error;
  }
}

/** The text so far a `later` answer carries: its words, where they stop, how far recognition is. */
export type SoFar = { text: string; shownToMs: number; recognizedToMs: number };

/**
 * The start of what a transcription that is still running has recognised, as one page to answer
 * from in the meantime: for a video's first transcript only (one being made again has its earlier
 * transcript, which `get_transcript` reads), and only what is there (null while nothing is). It
 * says what it is: not the transcript, no speakers, ending where recognition has got to.
 */
export function soFarPage(ctx: ToolContext, video: VideoDetail): SoFar | null {
  if (video.transcript.state !== "transcribing" || video.transcriptInfo !== null) return null;
  const segments = ctx.pipeline.textSoFar(ctx.userId, video.id);
  if (segments.length === 0) return null;
  const recognizedToMs = Math.max(...segments.map((s) => s.endMs));
  const render = (p: Paragraph) => `${stamp(ctx.publicOrigin, video, p.startMs)} ${p.text}`;
  const length = video.durationMs === null ? "" : `，全长 ${formatTimestamp(video.durationMs)}`;
  const header =
    `# ${oneLine(video.title)} — 已经识别出来的部分（00:00–${formatTimestamp(recognizedToMs)}${length}）\n\n` +
    "转录还没完成，这不是完整原文：后面的还在识别；没有标注说话人，专名和术语可能有同音错字；全部转完后会换成正式原文。\n\n";
  const page = transcriptPage({
    paragraphs: groupParagraphs(segments),
    fromMs: 0,
    maxChars: MCP_PAGE_CHARS,
    usedChars: header.length,
    render,
  });
  if (page.paragraphs.length === 0) return null;
  const shownToMs = Math.max(...page.paragraphs.map((p) => p.endMs));
  const footer =
    page.nextFromMs === null
      ? ""
      : `\n\n（已经识别到 ${formatTimestamp(recognizedToMs)}，这里只放了到 ${formatTimestamp(shownToMs)} 的部分）`;
  return {
    text: `${header}${page.paragraphs.map(render).join("\n\n")}${footer}`,
    shownToMs,
    recognizedToMs,
  };
}

/** Where a page stands, for the structured side of an answer that carries its words as text. */
export function pageInfo({ structured }: Reading): PageInfo {
  return {
    returned_range: structured.returned_range,
    next_from_seconds: structured.next_from_seconds,
    has_more: structured.has_more,
    transcript_revision: structured.transcript_revision,
    origin: structured.origin,
    speakers_pending: structured.speakers_pending,
  };
}
