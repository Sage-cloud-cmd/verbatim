import type { SeriesDetail, SeriesOverview, VideoPage, VideoSummary } from "@verbatim/contract";
import { findTimeMarks, formatTimestamp, inCategory } from "@verbatim/core";
import { ToolFailure } from "./errors";
import { detailLink, notesLabel, oneLine, platformLabel, transcriptLabel } from "./text";
import type { ToolContext, ToolInput, ToolResult } from "./tools";

export function seriesLink(publicOrigin: string, seriesId: string): string {
  return `${publicOrigin.replace(/\/+$/, "")}/series/${encodeURIComponent(seriesId)}`;
}

/** Where a video stands in its series, for a line about it: 「《课名》第 3/12 节」. */
export function seriesPlaceText(video: VideoSummary): string | null {
  const place = video.series;
  if (!place) return null;
  const of = place.total === null ? "" : `/${place.total}`;
  return `合集《${oneLine(place.title)}》第 ${place.index}${of} 节（series_id: \`${place.id}\`）`;
}

/**
 * The `##` headings of notes that say which stretch of the video they cover (`## 冲煮四步 [01:42 ~
 * 03:12]`), as written; headings without a time (`## 总结`) and code blocks are left out.
 */
export function notesHeadings(markdown: string): string[] {
  const headings: string[] = [];
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const marks = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (marks && marks[0] === fence[0] && marks.length >= fence.length) fence = null;
      continue;
    }
    if (marks) {
      fence = marks;
      continue;
    }
    const heading = /^ {0,3}##[ \t]+(.+?)[ \t#]*$/.exec(line)?.[1];
    if (heading && findTimeMarks(heading).length > 0) headings.push(oneLine(heading));
  }
  return headings;
}

const overviewLabel: Record<SeriesOverview["state"], string> = {
  none: "还没有整套概览",
  waiting: "整套概览稍后写好",
  writing: "整套概览正在写",
  ready: "整套概览",
  failed: "整套概览没写成",
};

/**
 * A series' parts as `list_videos` lists them: in their order, the same filters applied, paged
 * by a cursor that belongs to this series and these filters only.
 */
export async function seriesVideoPage(
  ctx: ToolContext,
  input: ToolInput<"list_videos"> & { series_id: string },
): Promise<VideoPage> {
  const filters = JSON.stringify([
    input.series_id,
    input.category ?? null,
    input.platform ?? null,
    input.transcript_state ?? null,
    input.date_field,
    input.after ?? null,
    input.before ?? null,
  ]);
  let offset = 0;
  if (input.cursor !== undefined) {
    try {
      const raw = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"));
      if (raw.f !== filters || !Number.isSafeInteger(raw.o) || raw.o < 0) throw new Error();
      offset = raw.o;
    } catch {
      throw new ToolFailure(
        "cursor 无效：第一页请省略 cursor；翻页时只能原样使用上次返回的 next_cursor，保持 series_id 和筛选不变。",
      );
    }
  }
  const detail = await ctx.library.getSeries(ctx.userId, input.series_id);
  const within = (date: string | null | undefined) =>
    (!input.after || (date != null && Date.parse(date) >= Date.parse(input.after))) &&
    (!input.before || (date != null && Date.parse(date) < Date.parse(input.before)));
  const listed = detail.parts
    .map((part) => part.video)
    .filter(
      (video) =>
        inCategory(video, input.category) &&
        (!input.platform || video.platform === input.platform) &&
        (!input.transcript_state || video.transcript.state === input.transcript_state) &&
        within(input.date_field === "transcribed" ? video.transcribedAt : video.createdAt),
    );
  const items = listed.slice(offset, offset + input.limit);
  const next = offset + items.length;
  return {
    items,
    total: listed.length,
    nextCursor:
      next < listed.length
        ? Buffer.from(JSON.stringify({ f: filters, o: next })).toString("base64url")
        : null,
  };
}

/** A series as a whole: its overview and its parts in order, within `max_chars`. */
export async function getSeries(
  ctx: ToolContext,
  input: ToolInput<"get_series">,
): Promise<ToolResult<"get_series">> {
  const detail: SeriesDetail = await ctx.library.getSeries(ctx.userId, input.series_id);
  const { series, overview } = detail;
  const allHeadings = detail.parts.map((part) =>
    part.notes ? notesHeadings(part.notes.markdown) : [],
  );
  const headingChars = allHeadings.flat().reduce((sum, heading) => sum + heading.length, 0);
  // The overview may take half the budget, more when the headings need less.
  const overviewBudget = Math.max(Math.floor(input.max_chars / 2), input.max_chars - headingChars);
  const fullOverview = overview.markdown;
  const shownOverview = fullOverview?.slice(0, overviewBudget) ?? null;
  let truncated = shownOverview !== fullOverview;
  let left = input.max_chars - (shownOverview?.length ?? 0);
  const headings = allHeadings.map((list) => {
    const kept: string[] = [];
    for (const heading of list) {
      if (heading.length > left) {
        truncated = true;
        continue;
      }
      kept.push(heading);
      left -= heading.length;
    }
    return kept;
  });
  const parts = detail.parts.map((part, i) => ({
    video_id: part.video.id,
    index: part.index,
    title: part.video.title,
    duration_seconds: part.video.durationMs === null ? null : part.video.durationMs / 1000,
    transcript: part.video.transcript,
    notes: part.video.notes,
    headings: headings[i] ?? [],
  }));
  const structured = {
    series_id: series.id,
    title: series.title,
    platform: series.platform,
    source_url: series.sourceUrl,
    parts_total: series.partsTotal,
    detail_url: seriesLink(ctx.publicOrigin, series.id),
    overview: { state: overview.state, markdown: shownOverview, stale: overview.stale },
    parts,
    truncated,
  };

  const size =
    series.partsTotal === null
      ? `库里有 ${series.parts.inLibrary} 节`
      : `共 ${series.partsTotal} 节，库里有 ${series.parts.inLibrary} 节`;
  const lines = [
    `# ${oneLine(series.title)}`,
    ...(series.sourceTitle ? [`原标题：${oneLine(series.sourceTitle)}`] : []),
    `series_id: ${series.id} · ${platformLabel[series.platform]} · ${size}（转好 ${series.parts.ready} 节${series.parts.active ? `，处理中 ${series.parts.active} 节` : ""}${series.parts.failed ? `，失败 ${series.parts.failed} 节` : ""}）`,
    `合集页：${structured.detail_url}`,
    "",
    `## ${overviewLabel[overview.state]}${overview.stale && overview.state !== "waiting" ? "（各节笔记已有变化，这份概览稍旧）" : ""}`,
  ];
  if (overview.error) lines.push(oneLine(overview.error));
  if (shownOverview) {
    lines.push(
      "概览由模型根据各节笔记写成，事实、数字和引用请用 get_transcript 核对原文。",
      "",
      shownOverview,
    );
    if (shownOverview !== fullOverview) lines.push("", "（概览已截短）");
  }
  lines.push("", "## 各节");
  for (const part of parts) {
    const length =
      part.duration_seconds === null
        ? ""
        : ` · 时长 ${formatTimestamp(part.duration_seconds * 1000)}`;
    lines.push(
      `${part.index}. **${oneLine(part.title)}** — ${transcriptLabel(part.transcript)} · ${notesLabel(part.notes)}${length} · video_id: \`${part.video_id}\` · ${detailLink(ctx.publicOrigin, part.video_id)}`,
      ...part.headings.map((heading) => `   - ${heading}`),
    );
  }
  if (truncated) lines.push("", "目录已截短：某一节的完整目录用 get_video_context 读。");
  lines.push(
    "",
    "## 下一步",
    "- 讲某一节：get_video_context(video_id) 看它的笔记和目录，get_transcript 读原文。",
    "- 在整套课里找某个说法：search_videos 后看命中属于哪一节。",
  );
  return { text: lines.join("\n"), structured };
}
