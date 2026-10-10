import {
  type CreateVideoResponse,
  type McpToolName,
  type mcpTools,
  type Notes,
  UPLOAD_LINK_TTL_HOURS,
  type VideoDetail,
} from "@verbatim/contract";
import {
  DomainError,
  extractUrl,
  formatTimestamp,
  groupParagraphs,
  type Library,
  type Paragraph,
  speakerLabel,
  type UploadLinks,
} from "@verbatim/core";
import type { z } from "zod";
import { ToolFailure } from "./errors";
import { readySegments, revisionChanged, videoContext } from "./materials";
import { factsReader, type Pipeline } from "./pipeline";
import { searchVideos } from "./search";
import {
  cannotFetchHint,
  detailLink,
  extensionOnlyPlatform,
  linkTimestamps,
  momentLink,
  nextStepText,
  notesLabel,
  oneLine,
  platformLabel,
  receivedText,
  stamp,
  toMcpVideo,
  transcriptLabel,
  transcriptStage,
  uploadLinkUrl,
} from "./text";
import { transcriptPage } from "./transcript-page";
import {
  awaitTranscript,
  type Held,
  progressPercent,
  progressReporter,
  type SendProgress,
  systemClock,
  type WaitClock,
} from "./wait";

type Tools = typeof mcpTools;
export type ToolInput<N extends McpToolName> = z.output<Tools[N]["input"]>;
export type ToolOutput<N extends McpToolName> = z.output<Tools[N]["output"]>;

/** A successful tool call: Markdown for models that read text, the contract shape for the rest. */
export type ToolResult<N extends McpToolName> = { text: string; structured: ToolOutput<N> };

export type ToolContext = {
  library: Library;
  uploadLinks: UploadLinks;
  /** What the waiting tools know about the work behind a video: worker, job clock, past pace. */
  pipeline: Pipeline;
  userId: string;
  publicOrigin: string;
  /** How long a call holds on for a transcript when it does not say (`wait_seconds` omitted). */
  defaultWaitSeconds: number;
  /** Time and sleep while holding on; tests replace it so that nothing really waits. */
  clock?: WaitClock | undefined;
};

/** What belongs to one call rather than to the person making it. */
export type ToolCall = {
  /** Sends a progress notification; present only when the request carried a progress token. */
  progress?: SendProgress | undefined;
  /** Aborts when the client cancels the request or goes away. */
  signal?: AbortSignal | undefined;
};

/**
 * The tools that use `ToolCall.progress`. A request to one of these that carries a progress token
 * is answered as an event stream; the others never have anything to say before their result.
 */
export const reportsProgress: ReadonlySet<McpToolName> = new Set<McpToolName>([
  "transcribe_video",
  "get_video_status",
]);

type Handlers = {
  [N in McpToolName]: (
    ctx: ToolContext,
    input: ToolInput<N>,
    call?: ToolCall,
  ) => Promise<ToolResult<N>>;
};

function videoFacts(video: VideoDetail): string {
  const facts = [platformLabel[video.platform]];
  if (video.transcribedAt) facts.push(`转录完成：${video.transcribedAt}`);
  if (video.durationMs !== null) facts.push(`时长 ${formatTimestamp(video.durationMs)}`);
  if (video.sourceUrl) facts.push(`原视频：${video.sourceUrl}`);
  return facts.join(" · ");
}

function notReady(ctx: ToolContext, video: VideoDetail): ToolFailure {
  const lines = [
    `「${oneLine(video.title)}」的转录还没好：${transcriptLabel(video.transcript)}。`,
    video.transcript.state === "failed"
      ? "转录失败了，可以到详情页重试。"
      : `下一步：先调用 get_video_status（video_id: \`${video.id}\`），它会等待转录并报告进度，然后按返回的 next 做。`,
    `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
  ];
  return new ToolFailure(lines.join("\n"));
}

/**
 * Seconds a call may take in all: the server's configured wait, which `wait_seconds` can shorten
 * but not stretch. The configured wait is what fits under the clients' tool timeouts; a model
 * that asks for more would only have its call cut off before the answer.
 */
function waitBudget(ctx: ToolContext, asked: number | undefined): number {
  return Math.min(asked ?? ctx.defaultWaitSeconds, ctx.defaultWaitSeconds);
}

/**
 * Holds the call on for the video's transcript for up to `waitSeconds`, reporting each visible
 * change to a client that asked for progress. `report` carries on from whatever the caller
 * already reported.
 */
function holdOn(
  ctx: ToolContext,
  videoId: string,
  waitSeconds: number,
  call: ToolCall | undefined,
  report = call?.progress ? progressReporter(call.progress) : undefined,
): Promise<Held> {
  return awaitTranscript({
    read: () => ctx.library.getVideo(ctx.userId, videoId),
    facts: factsReader(ctx.pipeline, ctx.userId),
    waitSeconds,
    signal: call?.signal,
    clock: ctx.clock,
    onRead: report
      ? (video) => report(transcriptStage(video.transcript), progressPercent(video.transcript))
      : undefined,
  });
}

/** What the wait decided, in the contract's shape (`Awaited`). */
function awaited(held: Held) {
  return {
    video: toMcpVideo(held.video),
    next: held.next,
    eta_seconds: held.etaSeconds,
    eta_basis: held.etaBasis,
  };
}

export const toolHandlers: Handlers = {
  async list_videos(ctx, input) {
    const page = await ctx.library
      .listVideos(ctx.userId, {
        cursor: input.cursor,
        limit: input.limit,
        category: input.category,
        platform: input.platform,
        transcriptState: input.transcript_state,
        sort: input.sort,
        dateField: input.date_field,
        after: input.after,
        before: input.before,
      })
      .catch((error: unknown) => {
        if (
          input.cursor !== undefined &&
          error instanceof DomainError &&
          error.code === "validation_failed"
        ) {
          throw new ToolFailure(
            "cursor 无效：第一页请省略 cursor；翻页时只能原样使用上次返回的 next_cursor，不要自行填写或猜测。" +
              "请立即用下面的参数重新调用 list_videos：\n\n```json\n" +
              JSON.stringify(
                Object.fromEntries(
                  Object.entries(input).filter(
                    ([key]) =>
                      key !== "cursor" &&
                      !(key === "sort" && input.sort === "newest") &&
                      !(key === "date_field" && input.date_field === "added"),
                  ),
                ),
              ) +
              "\n```",
          );
        }
        throw error;
      });
    const structured = {
      videos: page.items.map(toMcpVideo),
      next_cursor: page.nextCursor,
      total: page.total,
    };
    if (page.items.length === 0) {
      const text = input.cursor
        ? "没有更多视频了。"
        : "没有符合当前筛选条件的视频。可以调整筛选，或用 transcribe_video 提交视频。";
      return { text, structured };
    }
    const lines = [
      `匹配共 ${page.total} 个；本页 ${page.items.length} 个（排序：${input.sort}）：`,
      "",
    ];
    page.items.forEach((video, index) => {
      const facts = [platformLabel[video.platform], transcriptLabel(video.transcript)];
      if (video.transcribedAt) facts.push(`转录完成：${video.transcribedAt}`);
      if (video.durationMs !== null) facts.push(`时长 ${formatTimestamp(video.durationMs)}`);
      facts.push(video.notes.state === "ready" ? "有 AI 笔记" : "暂无 AI 笔记");
      facts.push(`video_id: \`${video.id}\``, `详情：${detailLink(ctx.publicOrigin, video.id)}`);
      lines.push(`${index + 1}. **${oneLine(video.title)}** — ${facts.join(" · ")}`);
    });
    if (page.nextCursor) {
      lines.push(
        "",
        `还有结果：next_cursor=${page.nextCursor}；保持筛选和排序不变继续 list_videos。`,
      );
    }
    return { text: lines.join("\n"), structured };
  },

  search_videos: searchVideos,

  async transcribe_video(ctx, input, call) {
    // The budget covers the whole call. Submitting can take seconds by itself (the platform is
    // asked about the link), and a client's timeout does not care where the time went.
    const clock = ctx.clock ?? systemClock;
    const started = clock.now();
    const url = extractUrl(input.url);
    if (!url) {
      throw new ToolFailure(
        "没有在这段文字里找到视频链接。请把视频链接，或 App 里复制的整段分享文字发来。",
      );
    }
    const extensionOnly = extensionOnlyPlatform(url);
    let response: CreateVideoResponse;
    if (extensionOnly) {
      // 小鹅通 and YouTube arrive through the extension; the server cannot fetch them, but it may
      // already have one.
      const existing = await ctx.library.lookup(ctx.userId, url);
      if (!existing) throw new ToolFailure(cannotFetchHint(extensionOnly));
      response = { video: existing, reused: true };
    } else {
      response = await ctx.library.submit(ctx.userId, { kind: "url", url });
    }
    const { reused } = response;
    const report = call?.progress ? progressReporter(call.progress) : undefined;
    await report?.(receivedText(response.video), 0);
    const spentSeconds = (clock.now() - started) / 1000;
    const held = await holdOn(
      ctx,
      response.video.id,
      Math.max(0, waitBudget(ctx, input.wait_seconds) - spentSeconds),
      call,
      report,
    );
    const { video, next } = held;
    const outcome = reused
      ? "这个视频已经在库里，直接复用"
      : next === "read"
        ? "已转录完成"
        : "已提交转录";
    const lines = [
      `${outcome}：**${oneLine(video.title)}**`,
      `video_id: \`${video.id}\` · 状态：${transcriptLabel(video.transcript)}`,
      `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
      nextStepText(video, held),
    ];
    return { text: lines.join("\n"), structured: { ...awaited(held), reused } };
  },

  async get_video_status(ctx, input, call) {
    const held = await holdOn(ctx, input.video_id, waitBudget(ctx, input.wait_seconds), call);
    const { video } = held;
    const lines = [
      `**${oneLine(video.title)}**`,
      `- 转录：${transcriptLabel(video.transcript)}`,
      `- 笔记：${notesLabel(video.notes)}`,
      `- 来源：${videoFacts(video)}`,
      `- 详情页：${detailLink(ctx.publicOrigin, video.id)}`,
      "",
      nextStepText(video, held),
    ];
    return { text: lines.join("\n"), structured: awaited(held) };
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
      "- 这是 AI 写的概览和目录。引用原话、用到事实和数字、判断是谁说的、出题之前，" +
        "用 get_transcript 按小节标题的时间区间（from_seconds / to_seconds）读原文核对，不一致时以原文为准。",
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
        revision: notes.revision,
        updated_at: notes.updatedAt,
        model: notes.model,
        transcript_revision: video.transcriptInfo?.revision ?? null,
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

    if (
      input.expected_revision !== undefined &&
      video.transcriptInfo?.revision !== input.expected_revision
    )
      throw revisionChanged();
    const all = groupParagraphs(await readySegments(ctx, video));
    const render = (p: Paragraph) =>
      `${stamp(video, p.startMs)} ${p.speaker === undefined ? "" : `${speakerLabel(p.speaker)}：`}${p.text}`;
    const voices = all.some((p) => p.speaker !== undefined)
      ? `${video.transcriptInfo?.origin === "platform_subtitles" ? "平台字幕原文" : "语音识别原文"}：说话人按声音区分并编号，编号不代表身份，谁是主持人、谁是嘉宾要结合上下文判断；专名和术语可能有同音错字。`
      : `${video.transcriptInfo?.origin === "platform_subtitles" ? "平台字幕原文" : "语音识别原文"}：没有标注说话人，专名和术语可能有同音错字。`;
    const header = (startMs: number) =>
      `# ${oneLine(video.title)} — 原文（从 ${formatTimestamp(startMs)} 起）\n\n${voices}\n\n`;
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
        ...(p.speaker === undefined ? {} : { speaker: p.speaker }),
        link: momentLink(video, p.startMs),
      })),
      next_from_seconds: nextFromSeconds,
      transcript_revision: video.transcriptInfo?.revision ?? null,
      origin: video.transcriptInfo?.origin ?? null,
      has_more: nextFromSeconds !== null,
      complete: nextFromSeconds === null,
      returned_range: page.paragraphs.length
        ? {
            from_seconds: (page.paragraphs[0]?.startMs ?? 0) / 1000,
            to_seconds: Math.max(...page.paragraphs.map((p) => p.endMs)) / 1000,
          }
        : null,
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
        : `（未完）下一页：from_seconds=${nextFromSeconds}，expected_revision=${video.transcriptInfo?.revision ?? "当前版本"}`;
    const text = `${header(first.startMs)}${page.paragraphs.map(render).join("\n\n")}\n\n${footer}`;
    return { text, structured };
  },
  get_video_context: videoContext,
  async retry_transcription(ctx, input) {
    const detail = await ctx.library.getVideo(ctx.userId, input.video_id);
    const active = ["queued", "fetching", "transcribing"].includes(detail.transcript.state);
    if (!active && !detail.transcribeAgain)
      throw new ToolFailure(
        "无法重新转录：服务器没有保留可用音频，且不能直接抓取这个来源。请在原视频页用 Verbatim 扩展重新导入，或重新上传原文件。",
      );
    let reused = active;
    const video = active
      ? detail
      : await ctx.library.retry(ctx.userId, detail.id).catch(async (error: unknown) => {
          if (error instanceof DomainError && error.code === "conflict") {
            const current = await ctx.library.getVideo(ctx.userId, detail.id);
            if (["queued", "fetching", "transcribing"].includes(current.transcript.state)) {
              reused = true;
              return current;
            }
          }
          throw error;
        });
    return {
      text: `${reused ? "复用正在处理的转录任务" : "已请求重新转录"}：${oneLine(video.title)}。下一步：现在就调用 get_video_status（video_id: \`${video.id}\`），它会等待转录并报告进度；若失败先解释原因，不要无限重试。`,
      structured: { video: toMcpVideo(video), reused },
    };
  },
  async generate_video_notes(ctx, input) {
    const detail = await ctx.library.getVideo(ctx.userId, input.video_id);
    if (detail.transcript.state !== "ready") throw notReady(ctx, detail);
    if (detail.notes.state === "unconfigured")
      throw new ToolFailure(
        "尚未配置 LLM，无法生成笔记。请先在 Verbatim 设置中配置自己的 LLM；已有转录可用 get_transcript 阅读。",
      );
    const active = detail.notes.state === "queued" || detail.notes.state === "generating";
    const video = active ? detail : await ctx.library.regenerateNotes(ctx.userId, detail.id);
    return {
      text: `${active ? "复用正在生成的笔记任务" : "已请求生成笔记"}：${oneLine(video.title)}。用 get_video_status 查看进度；完成后用 get_video_context 或 get_video_notes 阅读。`,
      structured: { video: toMcpVideo(video), reused: active },
    };
  },

  async create_upload_link(ctx, input) {
    const link = await ctx.uploadLinks.create(ctx.userId, input.title).catch((error: unknown) => {
      if (error instanceof DomainError && error.code === "limit_reached") {
        throw new ToolFailure(
          `还没用的上传链接太多了，不能再新建。请让用户用已经给出的链接上传（每个链接 ${UPLOAD_LINK_TTL_HOURS} 小时后自动失效），不要反复新建。`,
        );
      }
      throw error;
    });
    const url = uploadLinkUrl(ctx.publicOrigin, link.code);
    const what = input.title ? `「${oneLine(input.title)}」的` : "";
    const lines = [
      `${what}上传链接（只能用一次，${UPLOAD_LINK_TTL_HOURS} 小时内有效，到 ${link.expiresAt}）：`,
      "",
      url,
      "",
      `link_id: \`${link.id}\``,
      "请把链接原样发给用户：在手机、平板或电脑上打开，选一个视频或音频文件上传，不用登录 Verbatim。没有声音的录屏会被拒绝。",
      "用户说传好后，用 get_upload_link 查询这个 link_id；拿到视频后调用 get_video_status，它会等待转录并报告进度。",
    ];
    return {
      text: lines.join("\n"),
      structured: { url, link_id: link.id, expires_at: link.expiresAt },
    };
  },

  async get_upload_link(ctx, input) {
    const link = await ctx.uploadLinks.status(ctx.userId, input.link_id).catch((error: unknown) => {
      if (error instanceof DomainError && error.code === "not_found") {
        throw new ToolFailure(
          "找不到这个上传链接：link_id 不存在或不属于当前用户（过期几天后的链接会被清除）。需要的话用 create_upload_link 新建一个。",
        );
      }
      throw error;
    });
    const video =
      link.videoId === null
        ? null
        : await ctx.library.getVideo(ctx.userId, link.videoId).catch((error: unknown) => {
            if (error instanceof DomainError && error.code === "not_found") return null;
            throw error;
          });
    const structured = {
      state: link.state,
      expires_at: link.expiresAt,
      video: video ? toMcpVideo(video) : null,
    };
    if (link.state === "open") {
      const text = `用户还没有通过这个链接传上文件（链接到 ${link.expiresAt} 前有效）。传大文件要一会儿；等用户说传好了再查。`;
      return { text, structured };
    }
    if (link.state === "expired") {
      const text = `这个上传链接已经过期（${link.expiresAt}），没有传上文件。需要的话用 create_upload_link 新建一个。`;
      return { text, structured };
    }
    if (!video) {
      return {
        text: "这个链接已经用过，但它生成的视频后来被删除了。需要的话用 create_upload_link 新建一个。",
        structured,
      };
    }
    const lines = [
      `用户已经通过链接上传：**${oneLine(video.title)}**`,
      `video_id: \`${video.id}\` · 状态：${transcriptLabel(video.transcript)}`,
      `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
      video.transcript.state === "ready"
        ? "转录已就绪，可以直接用 get_video_notes 或 get_transcript。"
        : `下一步：现在就调用 get_video_status（video_id: \`${video.id}\`），它会等待转录并报告进度。`,
    ];
    return { text: lines.join("\n"), structured };
  },
};
