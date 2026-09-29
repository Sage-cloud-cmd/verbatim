import type {
  CreateVideoResponse,
  McpToolName,
  mcpTools,
  Notes,
  Segment,
  VideoDetail,
} from "@verbatim/contract";
import { DomainError, formatTimestamp, groupParagraphs, type Library } from "@verbatim/core";
import type { z } from "zod";
import { ToolFailure } from "./errors";
import {
  detailLink,
  extensionHint,
  extensionOnlyPlatform,
  linkTimestamps,
  momentLink,
  notesLabel,
  oneLine,
  platformLabel,
  stamp,
  toMcpVideo,
  transcriptLabel,
} from "./text";
import { transcriptPage } from "./transcript-page";

type Tools = typeof mcpTools;
export type ToolInput<N extends McpToolName> = z.output<Tools[N]["input"]>;
export type ToolOutput<N extends McpToolName> = z.output<Tools[N]["output"]>;

/** A successful tool call: Markdown for models that read text, the contract shape for the rest. */
export type ToolResult<N extends McpToolName> = { text: string; structured: ToolOutput<N> };

export type ToolContext = { library: Library; userId: string; publicOrigin: string };

type Handlers = {
  [N in McpToolName]: (ctx: ToolContext, input: ToolInput<N>) => Promise<ToolResult<N>>;
};

/** Enough segments for a 3-hour video many times over; guards against a cursor that never ends. */
const MAX_TRANSCRIPT_PAGES = 100;

function videoFacts(video: VideoDetail): string {
  const facts = [platformLabel[video.platform]];
  if (video.durationMs !== null) facts.push(`时长 ${formatTimestamp(video.durationMs)}`);
  if (video.sourceUrl) facts.push(`原视频：${video.sourceUrl}`);
  return facts.join(" · ");
}

function notReady(ctx: ToolContext, video: VideoDetail): ToolFailure {
  const lines = [
    `「${oneLine(video.title)}」的转录还没好：${transcriptLabel(video.transcript)}。`,
    video.transcript.state === "failed"
      ? "转录失败了，可以到详情页重试。"
      : "转录通常要几分钟，可以用 get_video_status 查询进度。",
    `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
  ];
  return new ToolFailure(lines.join("\n"));
}

async function readySegments(ctx: ToolContext, video: VideoDetail): Promise<Segment[]> {
  const segments: Segment[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TRANSCRIPT_PAGES; page++) {
    const result = await ctx.library.transcript(ctx.userId, video.id, { cursor, limit: 1000 });
    segments.push(...result.segments);
    if (result.nextCursor === null || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return segments;
}

export const toolHandlers: Handlers = {
  async list_videos(ctx, input) {
    const page = await ctx.library.listVideos(ctx.userId, {
      cursor: input.cursor,
      limit: input.limit,
    });
    const structured = { videos: page.items.map(toMcpVideo), next_cursor: page.nextCursor };
    if (page.items.length === 0) {
      const text = input.cursor
        ? "没有更多视频了。"
        : "库里还没有视频。可以用 transcribe_video 提交一个 B 站链接或公开的音视频链接。";
      return { text, structured };
    }
    const lines = [
      input.cursor
        ? `接下来的 ${page.items.length} 个视频（新的在前）：`
        : `最近的 ${page.items.length} 个视频（新的在前）：`,
      "",
    ];
    page.items.forEach((video, index) => {
      const facts = [platformLabel[video.platform], transcriptLabel(video.transcript)];
      if (video.durationMs !== null) facts.push(`时长 ${formatTimestamp(video.durationMs)}`);
      facts.push(video.notes.state === "ready" ? "有 AI 笔记" : "暂无 AI 笔记");
      facts.push(`video_id: \`${video.id}\``, `详情：${detailLink(ctx.publicOrigin, video.id)}`);
      lines.push(`${index + 1}. **${oneLine(video.title)}** — ${facts.join(" · ")}`);
    });
    if (page.nextCursor) {
      lines.push("", `还有更早的视频：list_videos(cursor="${page.nextCursor}")`);
    }
    return { text: lines.join("\n"), structured };
  },

  async search_videos(ctx, input) {
    const query = input.query.trim();
    if (query === "") throw new ToolFailure("关键词不能为空。");
    const { hits } = await ctx.library.search(ctx.userId, { q: query, limit: input.limit });

    // Search hits carry no source URL; fetch it once per video whose hits can jump to a moment.
    const needsSource = new Set(
      hits
        .filter(
          (hit) =>
            hit.startMs !== null && (hit.platform === "bilibili" || hit.platform === "youtube"),
        )
        .map((hit) => hit.videoId),
    );
    const sources = new Map<string, string | null>();
    await Promise.all(
      [...needsSource].map(async (id) => {
        try {
          sources.set(id, (await ctx.library.getVideo(ctx.userId, id)).sourceUrl);
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          sources.set(id, null);
        }
      }),
    );

    const structured = {
      hits: hits.map((hit) => ({
        video_id: hit.videoId,
        title: hit.title,
        start_seconds: hit.startMs === null ? null : hit.startMs / 1000,
        link:
          hit.startMs === null
            ? null
            : momentLink(
                { platform: hit.platform, sourceUrl: sources.get(hit.videoId) ?? null },
                hit.startMs,
              ),
        snippet: hit.snippet,
      })),
    };
    if (hits.length === 0) {
      return {
        text: `没有找到「${query}」。可以换个关键词，或用 list_videos 看看库里有哪些视频。`,
        structured,
      };
    }

    const groups = new Map<string, typeof hits>();
    for (const hit of hits) groups.set(hit.videoId, [...(groups.get(hit.videoId) ?? []), hit]);
    const lines = [`「${query}」共 ${hits.length} 处命中，来自 ${groups.size} 个视频：`];
    for (const [videoId, videoHits] of groups) {
      const head = videoHits[0] as (typeof hits)[number];
      const linkable = { platform: head.platform, sourceUrl: sources.get(videoId) ?? null };
      lines.push(
        "",
        `### ${oneLine(head.title)}`,
        `video_id: \`${videoId}\` · ${platformLabel[head.platform]} · 详情：${detailLink(ctx.publicOrigin, videoId)}`,
      );
      for (const hit of videoHits) {
        lines.push(
          hit.startMs === null
            ? `- 标题命中：${oneLine(hit.snippet)}`
            : `- ${stamp(linkable, hit.startMs)} ${oneLine(hit.snippet)}`,
        );
      }
    }
    return { text: lines.join("\n"), structured };
  },

  async transcribe_video(ctx, input) {
    const url = input.url.trim();
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
      throw new ToolFailure("请提供一个有效的 http 或 https 视频链接。");
    }
    const extensionOnly = extensionOnlyPlatform(url);
    let response: CreateVideoResponse;
    if (extensionOnly) {
      // These arrive through the extension; the server cannot fetch them, but it may already have one.
      const existing = await ctx.library.lookup(ctx.userId, url);
      if (!existing) throw new ToolFailure(extensionHint(extensionOnly));
      response = { video: existing, reused: true };
    } else {
      response = await ctx.library.submit(ctx.userId, { kind: "url", url });
    }
    const { video, reused } = response;
    const lines = [
      `${reused ? "这个视频已经在库里，直接复用" : "已提交转录"}：**${oneLine(video.title)}**`,
      `video_id: \`${video.id}\` · 状态：${transcriptLabel(video.transcript)}`,
      `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
      video.transcript.state === "ready"
        ? "转录已就绪，可以直接用 get_video_notes 或 get_transcript。"
        : "转录需要几分钟。用 get_video_status 查询进度，就绪后再用 get_video_notes / get_transcript。",
    ];
    return { text: lines.join("\n"), structured: { video: toMcpVideo(video), reused } };
  },

  async get_video_status(ctx, input) {
    const video = await ctx.library.getVideo(ctx.userId, input.video_id);
    const hint =
      video.transcript.state === "ready"
        ? "转录已就绪，可以用 get_video_notes 看笔记，用 get_transcript 读原文。"
        : video.transcript.state === "failed"
          ? "转录失败了，可以到详情页重试。"
          : "还在处理，稍等一两分钟再用 get_video_status 查询。";
    const lines = [
      `**${oneLine(video.title)}**`,
      `- 转录：${transcriptLabel(video.transcript)}`,
      `- 笔记：${notesLabel(video.notes)}`,
      `- 来源：${videoFacts(video)}`,
      `- 详情页：${detailLink(ctx.publicOrigin, video.id)}`,
      "",
      hint,
    ];
    return { text: lines.join("\n"), structured: { video: toMcpVideo(video) } };
  },

  async get_video_notes(ctx, input) {
    const video = await ctx.library.getVideo(ctx.userId, input.video_id);
    if (video.transcript.state !== "ready") throw notReady(ctx, video);
    let notes: Notes;
    try {
      notes = await ctx.library.notes(ctx.userId, video.id);
    } catch (error) {
      // No readable notes yet: say why, from the notes state, instead of a bare not_found.
      if (!(error instanceof DomainError) || !["not_found", "conflict"].includes(error.code)) {
        throw error;
      }
      throw new ToolFailure(
        [
          `「${oneLine(video.title)}」还没有 AI 笔记：${notesLabel(video.notes)}。`,
          "可以先用 get_transcript 读原文。",
          `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
        ].join("\n"),
      );
    }
    const markdown = linkTimestamps(notes.markdown, video);
    const facts = [
      `- 来源：${videoFacts(video)}`,
      `- 详情页：${detailLink(ctx.publicOrigin, video.id)}`,
    ];
    if (notes.edited) facts.push("- 这份笔记被人工修改过。");
    if (notes.stale) facts.push("- 转录在笔记写好之后更新过，笔记可能有过时的地方。");
    if (video.notes.state === "queued" || video.notes.state === "generating") {
      facts.push("- 新版笔记正在生成，下面是上一版。");
    }
    const text = [`# ${oneLine(video.title)}`, "", ...facts, "", "## AI 笔记", "", markdown].join(
      "\n",
    );
    return {
      text,
      structured: {
        video_id: video.id,
        title: video.title,
        markdown,
        edited: notes.edited,
        stale: notes.stale,
      },
    };
  },

  async get_transcript(ctx, input) {
    const fromMs = Math.round(input.from_seconds * 1000);
    const toMs = input.to_seconds === undefined ? undefined : Math.round(input.to_seconds * 1000);
    if (toMs !== undefined && toMs <= fromMs) {
      throw new ToolFailure("to_seconds 必须大于 from_seconds。");
    }
    const video = await ctx.library.getVideo(ctx.userId, input.video_id);
    if (video.transcript.state !== "ready") throw notReady(ctx, video);

    const all = groupParagraphs(await readySegments(ctx, video));
    const render = (p: { startMs: number; text: string }) => `${stamp(video, p.startMs)} ${p.text}`;
    const header = (startMs: number) =>
      `# ${oneLine(video.title)} — 原文（从 ${formatTimestamp(startMs)} 起）\n\n`;
    const page = transcriptPage({
      paragraphs: all,
      fromMs,
      toMs,
      maxChars: input.max_chars,
      usedChars: header(fromMs).length,
      render,
    });
    const nextFromSeconds = page.nextFromMs === null ? null : page.nextFromMs / 1000;
    const structured = {
      video_id: video.id,
      title: video.title,
      paragraphs: page.paragraphs.map((p) => ({
        start_seconds: p.startMs / 1000,
        end_seconds: p.endMs / 1000,
        text: p.text,
        link: momentLink(video, p.startMs),
      })),
      next_from_seconds: nextFromSeconds,
    };
    const first = page.paragraphs[0];
    if (!first) {
      return { text: `「${oneLine(video.title)}」在这个范围里没有可读的原文。`, structured };
    }
    const footer =
      nextFromSeconds === null
        ? toMs === undefined
          ? "（已到结尾）"
          : "（已到 to_seconds）"
        : `（未完）下一页：from_seconds=${nextFromSeconds}`;
    const text = `${header(first.startMs)}${page.paragraphs.map(render).join("\n\n")}\n\n${footer}`;
    return { text, structured };
  },
};
