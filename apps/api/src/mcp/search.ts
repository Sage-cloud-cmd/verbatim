import type { SearchHit } from "@verbatim/contract";
import { DomainError, formatTimestamp, groupParagraphs, speakerLabel } from "@verbatim/core";
import { ToolFailure } from "./errors";
import { readySegments, revisionChanged } from "./materials";
import { detailLink, momentLink, oneLine, stamp } from "./text";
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

/** How many videos the first and last lines name; the structured side lists every one. */
const VIDEOS_NAMED = 15;
/** A title in those lines is cut to this many characters. */
const TITLE_CHARS = 30;

function shortTitle(title: string): string {
  const one = oneLine(title);
  return one.length > TITLE_CHARS ? `《${one.slice(0, TITLE_CHARS)}…》` : `《${one}》`;
}

/** A stretch of one video around one or more of its matched lines (`found`), or its title. */
type Window = { hit: SearchHit; from: number; to: number; found: SearchHit[] };

/**
 * One video's matches on this page: its lines in spoken order, merged where their context would
 * overlap, then its title. A page across the library has videos taking turns (a few matches of
 * each, the video with more matches first), so one video's matches are not next to each other;
 * gathered here, each video is shown once, in the order it first appears.
 */
function byVideo(found: readonly SearchHit[], contextMs: number): Window[][] {
  const videos = new Map<string, { lines: SearchHit[]; title: SearchHit | null }>();
  for (const hit of found) {
    const video = videos.get(hit.videoId) ?? { lines: [], title: null };
    videos.set(hit.videoId, video);
    if (hit.startMs === null) video.title ??= hit;
    else video.lines.push(hit);
  }
  return [...videos.values()].map(({ lines, title }) => {
    const windows: Window[] = [];
    for (const hit of [...lines].sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0))) {
      if (hit.transcriptRevision !== lines[0]?.transcriptRevision) throw revisionChanged();
      const from = Math.max(0, (hit.startMs ?? 0) - contextMs);
      const to = (hit.startMs ?? 0) + Math.max(1, contextMs);
      const previous = windows.at(-1);
      if (previous && from <= previous.to) {
        previous.to = Math.max(previous.to, to);
        previous.found.push(hit);
      } else windows.push({ hit, from, to, found: [hit] });
    }
    if (title) windows.push({ hit: title, from: 0, to: 0, found: [] });
    return windows;
  });
}

/**
 * `《A》30 处、《B》4 处`, the first `VIDEOS_NAMED`, and how many more there are: a least when the
 * library listed only the videos with the most matches (`capped`).
 */
function countsOf(videos: readonly { title: string; hits: number }[], capped: boolean): string {
  const named = videos.slice(0, VIDEOS_NAMED).map((v) => `${shortTitle(v.title)}${v.hits} 处`);
  const more = videos.length - VIDEOS_NAMED;
  return more > 0
    ? `${named.join("、")}，等另外 ${more} 个${capped ? "以上的" : ""}视频`
    : named.join("、");
}

export async function searchVideos(
  ctx: ToolContext,
  input: ToolInput<"search_videos">,
): Promise<ToolResult<"search_videos">> {
  const query = input.query.trim();
  if (!query) throw new ToolFailure("关键词不能为空。");
  const result = await ctx.library
    .search(ctx.userId, {
      q: query,
      limit: input.limit,
      videoId: input.video_id,
      cursor: input.cursor,
    })
    .catch((error: unknown) => {
      if (
        input.cursor !== undefined &&
        error instanceof DomainError &&
        error.code === "validation_failed"
      ) {
        throw new ToolFailure(
          "cursor 无效：它不是这次搜索给的 next_cursor（换了 query 或 video_id，或者来自服务器更新之前）。下一步：去掉 cursor，用同样的 query 和 video_id 重新调用 search_videos，从第一页看起。",
        );
      }
      throw error;
    });
  const hits: ToolResult<"search_videos">["structured"]["hits"] = [];
  const groups = byVideo(result.hits, input.context_seconds * 1000);
  const windowCount = groups.reduce((sum, windows) => sum + windows.length, 0);
  let remaining = 12_000;
  for (const windows of groups) {
    const lines = windows.filter((window) => window.found.length > 0);
    const first = lines[0]?.hit;
    // One read of the video for all its windows: the revision the matches were found in must
    // still be the one there is, or old matches would be shown as evidence from the new text.
    const video = first ? await ctx.library.getVideo(ctx.userId, first.videoId) : null;
    if (
      video &&
      first?.transcriptRevision !== undefined &&
      video.transcriptInfo?.revision !== first.transcriptRevision
    )
      throw revisionChanged();
    for (const window of windows) {
      const { hit } = window;
      const paragraphs =
        video && window.found.length > 0
          ? groupParagraphs(
              await readySegments(ctx, video, { fromMs: window.from, toMs: window.to }),
            )
          : [];
      const context: (typeof hits)[number]["context"] = [];
      let used = 0;
      const budget = Math.min(remaining, Math.max(300, Math.floor(12_000 / windowCount)));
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
        link:
          hit.startMs === null ? null : momentLink(ctx.publicOrigin, linkable(hit), hit.startMs),
        snippet: hit.snippet,
        match: hit.match,
        matched_seconds: window.found.map((line) => (line.startMs ?? 0) / 1000),
        context,
        context_truncated: context.length !== paragraphs.length,
        transcript_revision:
          hit.startMs === null ? null : (video?.transcriptInfo?.revision ?? null),
      });
    }
  }
  const total = result.total ?? result.hits.length;
  const everywhere = input.video_id === undefined;
  const counted = everywhere ? result.videos : undefined;
  const structured = {
    hits,
    total,
    next_cursor: result.nextCursor ?? null,
    ...(counted
      ? { videos: counted.map((v) => ({ video_id: v.videoId, title: v.title, hits: v.hits })) }
      : {}),
  };

  // The library lists the videos with the most matches only (at most 50): their matches then add
  // up to less than all there are, and how many videos there are is not known.
  const capped = (counted?.reduce((sum, v) => sum + v.hits, 0) ?? 0) < total;
  const shown = new Map<string, number>();
  for (const hit of result.hits) shown.set(hit.videoId, (shown.get(hit.videoId) ?? 0) + 1);
  const lines: string[] = [];
  if (!everywhere) {
    lines.push(`「${query}」共 ${total} 处命中；本页 ${hits.length} 个结果（重叠原文已合并）。`);
  } else if (total > 0) {
    // How far the topic reaches comes first, from every video's count: a page shows only a few
    // matches of each, and the model is not to take the videos on it for all there are.
    const reach = counted?.length
      ? `，涉及 ${counted.length} 个${capped ? "以上" : ""}视频：${countsOf(counted, capped)}`
      : "";
    lines.push(
      `「${query}」共 ${total} 处命中${reach}。`,
      `本页 ${result.hits.length} 处，来自其中 ${shown.size} 个视频（各视频轮流列出，命中多的在前；重叠的原文已合并）。`,
    );
  }
  let previousVideo: string | null = null;
  hits.forEach((hit, index) => {
    const window = windowAt(groups, index);
    const at = (seconds: number) => stamp(ctx.publicOrigin, linkable(window.hit), seconds * 1000);
    const { found } = window;
    if (hit.video_id !== previousVideo) {
      previousVideo = hit.video_id;
      const all = counted?.find((v) => v.videoId === hit.video_id)?.hits;
      const counts = everywhere
        ? `（本页 ${shown.get(hit.video_id) ?? 0} 处${all === undefined ? "" : `，共 ${all} 处`}）`
        : "";
      lines.push(
        "",
        `### ${oneLine(hit.title)}${counts}`,
        `video_id: ${hit.video_id} · 详情：${detailLink(ctx.publicOrigin, hit.video_id)}`,
      );
    } else lines.push("");
    if (hit.match === "title") lines.push(`标题命中：${oneLine(hit.snippet)}`);
    else {
      // Each matched line at its own moment, to quote it by: the context below starts each
      // paragraph at the paragraph's start, which can be well before the words.
      lines.push(`命中 ${found.length} 处（转录版本 ${hit.transcript_revision ?? "未知"}）：`);
      for (const line of found) {
        lines.push(`- ${at((line.startMs ?? 0) / 1000)} ${oneLine(line.snippet)}`);
      }
      const first = hit.context[0];
      const last = hit.context.at(-1);
      if (first && last) {
        const range = `${formatTimestamp(first.start_seconds * 1000)}–${formatTimestamp(last.end_seconds * 1000)}`;
        lines.push(`原文范围：${range}（本次实际返回）`);
      }
      lines.push(
        ...hit.context.map(
          (p) =>
            `${at(p.start_seconds)} ${p.speaker === undefined ? "" : `${speakerLabel(p.speaker)}：`}${p.text}`,
        ),
      );
      if (hit.context_truncated)
        lines.push(
          `原文上下文已截短，请用 get_transcript(video_id="${hit.video_id}", from_seconds=${hit.start_seconds}, expected_revision=${hit.transcript_revision ?? "当前版本"}) 继续核对。`,
        );
    }
  });
  if (total === 0) lines.push(await noHitsText(ctx, input.video_id));
  if (everywhere) {
    // Which videos have matches no page has shown yet is only known on the first page: a later
    // one does not say which videos earlier pages were through with.
    const elsewhere =
      input.cursor === undefined ? (counted ?? []).filter((v) => !shown.has(v.videoId)) : [];
    if (elsewhere.length > 0) {
      const named = elsewhere
        .slice(0, VIDEOS_NAMED)
        .map((v) => `${shortTitle(v.title)}${v.hits} 处（video_id: \`${v.videoId}\`）`);
      const more = elsewhere.length - VIDEOS_NAMED;
      const others = more > 0 ? `，等另外 ${more} 个${capped ? "以上的视频" : ""}` : "";
      lines.push("", `本页没有轮到的视频：${named.join("、")}${others}。`);
    }
    if (structured.next_cursor)
      lines.push(
        "",
        `还有没列出的命中。下一页：用 next_cursor=${structured.next_cursor} 再调用 search_videos（query 不变、不带 video_id），各视频接着轮流列出；只看某一个视频的全部命中，就带上它的 video_id 重新搜。`,
      );
  } else if (structured.next_cursor)
    lines.push(
      "",
      `未完：next_cursor=${structured.next_cursor}；保持原 query 和 video_id 继续查询。`,
    );
  return { text: lines.join("\n"), structured };
}

/** The `index`-th window across the groups, in the order the structured hits list them. */
function windowAt(groups: readonly Window[][], index: number): Window {
  let rest = index;
  for (const windows of groups) {
    if (rest < windows.length) return windows[rest] as Window;
    rest -= windows.length;
  }
  throw new Error("search window missing");
}
