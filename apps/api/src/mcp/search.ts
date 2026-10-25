import type { SearchHit } from "@verbatim/contract";
import { groupParagraphs, speakerLabel } from "@verbatim/core";
import { ToolFailure } from "./errors";
import { readySegments, revisionChanged } from "./materials";
import { detailLink, momentLink, oneLine } from "./text";
import type { ToolContext, ToolInput, ToolResult } from "./tools";

/** A video this long fits on one page of `get_transcript`: reading it beats guessing at phrases. */
const ONE_PAGE_MS = 20 * 60_000;

/** The video a hit is in, as `momentLink` takes it. */
function linkable(hit: SearchHit) {
  return { id: hit.videoId, platform: hit.platform, sourceUrl: hit.sourceUrl };
}

/**
 * What no hits means, so that it is not read as "never mentioned": the search finds the query
 * as it was spoken, in one piece, inside one sentence (or in a title). Within one video the way
 * on is to read: the whole transcript when it is short, the notes' time outline when it is not.
 */
async function noHitsText(ctx: ToolContext, videoId: string | undefined): Promise<string> {
  const what =
    "没有命中，但这不代表没讲到：这个搜索只认原话里连在一起、出现在同一句内的字词（标题同理），不懂同义词，也不能把几个关键词或一句问话一起搜。换成讲者会直接说出口的一个短词再试";
  if (videoId === undefined) return `${what}，或用 list_videos 找到视频后读原文。`;
  const video = await ctx.library.getVideo(ctx.userId, videoId);
  return video.durationMs !== null && video.durationMs > ONE_PAGE_MS
    ? `${what}；这个视频较长，也可以先用 get_video_notes 的时间目录定位，再用 get_transcript 读那一段（video_id: \`${videoId}\`）。`
    : `${what}；这个视频不长，直接用 get_transcript 读全文更可靠（video_id: \`${videoId}\`）。`;
}

export async function searchVideos(
  ctx: ToolContext,
  input: ToolInput<"search_videos">,
): Promise<ToolResult<"search_videos">> {
  const query = input.query.trim();
  if (!query) throw new ToolFailure("关键词不能为空。");
  const result = await ctx.library.search(ctx.userId, {
    q: query,
    limit: input.limit,
    videoId: input.video_id,
    cursor: input.cursor,
  });
  const hits: ToolResult<"search_videos">["structured"]["hits"] = [];
  const windows: {
    hit: (typeof result.hits)[number];
    from: number;
    to: number;
    matches: number[];
  }[] = [];
  for (const hit of result.hits) {
    const from = Math.max(0, (hit.startMs ?? 0) - input.context_seconds * 1000);
    const to = (hit.startMs ?? 0) + Math.max(1, input.context_seconds * 1000);
    const previous = windows.at(-1);
    if (
      hit.startMs !== null &&
      previous?.hit.startMs !== null &&
      previous?.hit.videoId === hit.videoId &&
      from <= previous.to
    ) {
      if (hit.transcriptRevision !== previous.hit.transcriptRevision) throw revisionChanged();
      previous.to = Math.max(previous.to, to);
      previous.matches.push(hit.startMs / 1000);
    } else
      windows.push({ hit, from, to, matches: hit.startMs === null ? [] : [hit.startMs / 1000] });
  }
  let remaining = 12_000;
  for (const window of windows) {
    const { hit } = window;
    const video = hit.startMs === null ? null : await ctx.library.getVideo(ctx.userId, hit.videoId);
    if (
      video &&
      hit.transcriptRevision !== undefined &&
      video.transcriptInfo?.revision !== hit.transcriptRevision
    )
      throw revisionChanged();
    const paragraphs = video
      ? groupParagraphs(await readySegments(ctx, video, { fromMs: window.from, toMs: window.to }))
      : [];
    const context: (typeof hits)[number]["context"] = [];
    let used = 0;
    const budget = Math.min(remaining, Math.max(300, Math.floor(12_000 / windows.length)));
    for (const p of paragraphs) {
      if (used + p.text.length > budget) break;
      used += p.text.length;
      context.push({
        start_seconds: p.startMs / 1000,
        end_seconds: p.endMs / 1000,
        text: p.text,
        ...(p.speaker === undefined ? {} : { speaker: p.speaker }),
        link: momentLink(ctx.publicOrigin, linkable(hit), p.startMs),
      });
    }
    remaining -= used;
    hits.push({
      video_id: hit.videoId,
      title: hit.title,
      start_seconds: hit.startMs === null ? null : hit.startMs / 1000,
      end_seconds:
        paragraphs.at(-1)?.endMs === undefined ? null : (paragraphs.at(-1)?.endMs ?? 0) / 1000,
      link: hit.startMs === null ? null : momentLink(ctx.publicOrigin, linkable(hit), hit.startMs),
      snippet: hit.snippet,
      match: hit.match,
      matched_seconds: window.matches,
      context,
      context_truncated: context.length !== paragraphs.length,
      transcript_revision: video?.transcriptInfo?.revision ?? null,
    });
  }
  const structured = {
    hits,
    total: result.total ?? result.hits.length,
    next_cursor: result.nextCursor ?? null,
  };
  const lines = [
    `「${query}」共 ${structured.total} 处命中；本页 ${hits.length} 个结果（重叠原文已合并）。`,
  ];
  for (const hit of hits) {
    lines.push(
      "",
      `### ${oneLine(hit.title)}`,
      `video_id: ${hit.video_id} · 详情：${detailLink(ctx.publicOrigin, hit.video_id)}`,
    );
    if (hit.match === "title") lines.push(`标题命中：${oneLine(hit.snippet)}`);
    else {
      lines.push(
        `命中：${hit.matched_seconds.join(", ")}s · 转录版本 ${hit.transcript_revision ?? "未知"}`,
      );
      if (hit.context.length)
        lines.push(
          `原文范围：${hit.context[0]?.start_seconds}s–${hit.context.at(-1)?.end_seconds}s（本次实际返回）`,
        );
      lines.push(
        ...hit.context.map(
          (p) =>
            `[${p.start_seconds}s]${p.link ? `(${p.link})` : ""} ${p.speaker === undefined ? "" : `${speakerLabel(p.speaker)}：`}${p.text}`,
        ),
      );
      if (hit.context_truncated)
        lines.push(
          `原文上下文已截短，请用 get_transcript(video_id="${hit.video_id}", from_seconds=${hit.start_seconds}, expected_revision=${hit.transcript_revision ?? "当前版本"}) 继续核对。`,
        );
    }
  }
  if (structured.total === 0) lines.push(await noHitsText(ctx, input.video_id));
  if (structured.next_cursor)
    lines.push(
      "",
      `未完：next_cursor=${structured.next_cursor}；保持原 query 和 video_id 继续查询。`,
    );
  return { text: lines.join("\n"), structured };
}
