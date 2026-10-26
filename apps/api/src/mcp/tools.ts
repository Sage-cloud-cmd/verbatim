import {
  type CreateVideoResponse,
  type McpToolName,
  type mcpTools,
  type Notes,
  UPLOAD_LINK_TTL_HOURS,
  type VideoDetail,
  type VideoSummary,
} from "@verbatim/contract";
import {
  DomainError,
  extractUrl,
  formatTimestamp,
  type Library,
  type UploadLinks,
} from "@verbatim/core";
import type { z } from "zod";
import { ToolFailure } from "./errors";
import { revisionChanged, videoContext } from "./materials";
import { seriesNote, within } from "./parts";
import { factsReader, type Pipeline } from "./pipeline";
import { firstPage, pageInfo, readTranscript, soFarPage, soFarReading } from "./reading";
import { searchVideos } from "./search";
import { getSeries, seriesPlaceText, seriesVideoPage } from "./series";
import {
  activeLimitText,
  cannotFetchHint,
  detailLink,
  etaText,
  extensionOnlyPlatform,
  failedAdvice,
  handOverAgain,
  isShortLink,
  linkTimestamps,
  nextStepText,
  notesAdvice,
  notesLabel,
  oneLine,
  ownVideoLink,
  platformLabel,
  receivedText,
  SHORT_LINK_HINT,
  settingsLink,
  stamp,
  toMcpVideo,
  transcriptLabel,
  transcriptStage,
  unsupportedHint,
  uploadLinkUrl,
} from "./text";
import {
  awaitTranscript,
  type Held,
  LONG_ETA_SECONDS,
  type ProgressLog,
  pollUntil,
  progressPercent,
  progressReporter,
  type SendProgress,
  seriesCall,
  seriesEnd,
  systemClock,
  WAITS_AHEAD,
  type WaitClock,
  type WaitSeries,
} from "./wait";

type Tools = typeof mcpTools;
export type ToolInput<N extends McpToolName> = z.output<Tools[N]["input"]>;
export type ToolOutput<N extends McpToolName> = z.output<Tools[N]["output"]>;

/** A successful tool call: Markdown for models that read text, the contract shape for the rest. */
export type ToolResult<N extends McpToolName> = { text: string; structured: ToolOutput<N> };

export type ToolContext = {
  /**
   * Set when the call is not to run at all (the person is over the request limit): every tool then
   * answers with this as its error.
   */
  refusal?: string | undefined;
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
  /**
   * What the server remembers of running jobs' progress across calls (one per server), so that a
   * job stuck at a percentage is not promised to be done in seconds call after call.
   */
  progressLog?: ProgressLog | undefined;
  /**
   * The calls each turn has made about a video (one per server), so that no turn is told to call
   * again past what it can afford, whatever the video's state.
   */
  waitSeries?: WaitSeries | undefined;
  /** Aborts when the server is told to stop: calls that are holding on answer at once. */
  stopping?: AbortSignal | undefined;
  /**
   * False in production: an answer outside the contract is logged and still given. Anywhere else
   * (the default) it is a failure, so that tests and development catch it.
   */
  checkOutputs?: boolean | undefined;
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
  "get_upload_link",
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

/** Why there is nothing to read yet, and the one thing to do about it with the tools at hand. */
function notReady(ctx: ToolContext, video: VideoDetail): ToolFailure {
  const lines =
    video.transcript.state === "failed"
      ? [
          `「${oneLine(video.title)}」没有可读的原文：${transcriptLabel(video.transcript)}。`,
          failedAdvice(ctx.publicOrigin, video),
        ]
      : [
          `「${oneLine(video.title)}」的转录还没好：${transcriptLabel(video.transcript)}。`,
          `下一步：先调用 get_video_status（video_id: \`${video.id}\`），它会等待转录并报告进度，然后按返回的 next 做。`,
        ];
  return new ToolFailure(lines.join("\n"));
}

/**
 * What transcribing a video again costs and changes, said when it is asked for (there is no step
 * to confirm it first): the whole video is recognised again on the person's own service, and a
 * transcript that is there is replaced, its AI notes written again from the new one.
 */
function retryCost(video: VideoDetail): string {
  const charge = "这会用用户自己的语音识别服务把整个视频重新识别一遍，按时长再计一次费";
  if (video.transcriptInfo === null) return `${charge}。`;
  const notes =
    video.notes.state === "unconfigured"
      ? ""
      : "，AI 笔记也会按新原文重写一遍（写笔记的模型同样计费；人工改过的笔记不会被覆盖，只标为过时）";
  return `${charge}；转好后原文换成新的一版${notes}。转好之前，之前的原文和笔记照常可读。`;
}

/** A transcript being made: nothing to submit again, something to wait for. */
function inProgress(video: VideoSummary): boolean {
  return ["queued", "fetching", "transcribing"].includes(video.transcript.state);
}

/**
 * A job queued within this call, give or take this much between the two clocks that say so
 * (the call's own and the database's).
 */
const RESUBMIT_SLACK_MS = 1_000;
/** How long an answer may still wait for what is known about a video's other parts. */
const SERIES_GRACE_MS = 1_000;

/**
 * The person's transcriptions that hold the places of the per-person limit, for telling them
 * what is in the way.
 */
async function activeTranscriptions(ctx: ToolContext): Promise<VideoSummary[]> {
  const page = await ctx.library.listVideos(ctx.userId, { category: "active", limit: 20 });
  return page.items.filter(inProgress);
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
/** How a call holds on as part of its turn (`WaitSeries`): `fresh` for one that starts a turn. */
type Turn = { fresh?: boolean };

async function holdOn(
  ctx: ToolContext,
  videoId: string,
  waitSeconds: number,
  call: ToolCall | undefined,
  report = call?.progress ? progressReporter(call.progress) : undefined,
  turn: Turn = {},
): Promise<Held> {
  const clock = ctx.clock ?? systemClock;
  const key = seriesKey(ctx, videoId);
  const calls = ctx.waitSeries
    ? seriesCall(ctx.waitSeries, key, clock.now(), turn.fresh === true)
    : 1;
  const callsLeft = 1 + WAITS_AHEAD - calls;
  const held = await awaitTranscript({
    read: () => ctx.library.getVideo(ctx.userId, videoId),
    facts: factsReader(ctx.pipeline, ctx.userId),
    waitSeconds,
    horizonSeconds: Math.max(0, callsLeft) * ctx.defaultWaitSeconds,
    callsLeft,
    progressLog: ctx.progressLog
      ? { log: ctx.progressLog, key: `${ctx.userId}:${videoId}` }
      : undefined,
    signal: call?.signal,
    stop: ctx.stopping,
    clock: ctx.clock,
    onRead: report
      ? (video) => report(transcriptStage(video.transcript), progressPercent(video.transcript))
      : undefined,
  });
  if (ctx.waitSeries) {
    const settled = held.next === "read" || held.next === "failed";
    seriesEnd(ctx.waitSeries, key, clock.now(), settled);
  }
  return held;
}

/**
 * The calls a turn made under `from` (an upload link's, while its file was arriving) go on under
 * the video's own count once there is a video, whichever tool the turn then calls.
 */
function carrySeries(ctx: ToolContext, from: string, videoId: string): void {
  const series = ctx.waitSeries;
  const carried = series?.get(from);
  if (!series || !carried) return;
  series.delete(from);
  const own = series.get(seriesKey(ctx, videoId));
  if (!own || own.calls < carried.calls) series.set(seriesKey(ctx, videoId), carried);
}

/** Where the calls of a person's turn about one video are counted. */
function seriesKey(ctx: ToolContext, videoId: string): string {
  return `${ctx.userId}:${videoId}`;
}

/**
 * The answer about a video a call held on for (`Awaited` in the contract): `head`, the one thing
 * to do next, and between them, once the transcript is ready, its first page. The page's words
 * go into the text only; the structured side says where the page stands.
 */
async function heldAnswer(ctx: ToolContext, held: Held, head: string[]) {
  const reading = held.next === "read" ? await firstPage(ctx, held.video) : null;
  const page = reading ? pageInfo(reading) : null;
  // Too far off to wait for in this turn: what is recognised already, to answer from meanwhile.
  const soFar = held.next === "later" ? soFarPage(ctx, held.video) : null;
  const lines = [
    ...head,
    "",
    ...(reading ? [reading.text, ""] : []),
    ...(soFar ? [soFar.text, ""] : []),
    nextStepText(ctx.publicOrigin, held.video, held, page, soFar),
  ];
  return {
    text: lines.join("\n"),
    structured: {
      video: toMcpVideo(held.video),
      next: held.next,
      eta_seconds: held.etaSeconds,
      eta_basis: held.etaBasis,
      transcript: page,
      ...(soFar
        ? {
            text_so_far: {
              to_seconds: soFar.shownToMs / 1000,
              recognized_to_seconds: soFar.recognizedToMs / 1000,
            },
          }
        : {}),
    },
  };
}

export const toolHandlers: Handlers = {
  async list_videos(ctx, input) {
    const { series_id } = input;
    const page =
      series_id !== undefined
        ? await seriesVideoPage(ctx, { ...input, series_id })
        : await ctx.library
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
      `匹配共 ${page.total} 个；本页 ${page.items.length} 个（排序：${series_id === undefined ? input.sort : "合集里的顺序"}）：`,
      "",
    ];
    page.items.forEach((video, index) => {
      const facts = [platformLabel[video.platform], transcriptLabel(video.transcript)];
      if (video.transcribedAt) facts.push(`转录完成：${video.transcribedAt}`);
      if (video.durationMs !== null) facts.push(`时长 ${formatTimestamp(video.durationMs)}`);
      facts.push(video.notes.state === "ready" ? "有 AI 笔记" : "暂无 AI 笔记");
      const place = seriesPlaceText(video);
      if (place) facts.push(place);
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
    // A link to a video's page here (from an answer, or copied from the website) names the video.
    const own = ownVideoLink(ctx.publicOrigin, url);
    let response: CreateVideoResponse;
    if (own) {
      const video = await ctx.library.getVideo(ctx.userId, own.id).catch((error: unknown) => {
        // Someone else's video and one that is gone are told apart by nothing, as everywhere;
        // looking for it with list_videos or search_videos would not find it either.
        if (error instanceof DomainError && error.code === "not_found") {
          throw new ToolFailure(
            "这个视频不在当前的视频库里（可能不是这个账号的，或已删除），请发原视频的链接。",
          );
        }
        throw error;
      });
      response = { video, reused: true };
    } else if (extensionOnly) {
      // 小鹅通 and YouTube arrive through the extension; the server cannot fetch them, but it may
      // already have one.
      const existing = await ctx.library.lookup(ctx.userId, url);
      if (!existing) throw new ToolFailure(cannotFetchHint(ctx.publicOrigin, extensionOnly));
      response = { video: existing, reused: true };
    } else {
      try {
        response = await ctx.library.submit(ctx.userId, { kind: "url", url });
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        // A short link is no kind of source yet: what failed is following it.
        if (error.code === "unsupported_source") {
          throw new ToolFailure(
            isShortLink(url) ? SHORT_LINK_HINT : unsupportedHint(ctx.publicOrigin, url),
          );
        }
        if (error.code === "limit_reached") {
          throw new ToolFailure(activeLimitText(await activeTranscriptions(ctx)));
        }
        throw error;
      }
    }
    const { reused } = response;
    const spentMs = clock.now() - started;
    // A video that was already here with a failed transcription is queued again by submitting
    // its link (the library's rule); that is something done, not "nothing to do".
    const requeuedMs =
      reused && inProgress(response.video)
        ? ctx.pipeline.requeuedMs(ctx.userId, response.video.id)
        : null;
    const resubmitted = requeuedMs !== null && requeuedMs <= spentMs + RESUBMIT_SLACK_MS;
    const report = call?.progress ? progressReporter(call.progress) : undefined;
    await report?.(receivedText(response.video), 0);
    // The same link again while its video is still being made, soon after the last call, is that
    // turn going on (a model calling this instead of get_video_status): it does not get a fresh
    // budget. A new video, one queued again by this call, or a request after a pause does.
    const continuing = reused && !resubmitted && inProgress(response.video);
    // Meanwhile, the other parts of a Bilibili video: handed over when asked for, else counted.
    const series = seriesNote(
      ctx.library,
      ctx.userId,
      response.video,
      input.all_parts === true,
      !reused || resubmitted,
    );
    const held = await holdOn(
      ctx,
      response.video.id,
      Math.max(0, waitBudget(ctx, input.wait_seconds) - spentMs / 1000),
      call,
      report,
      { fresh: !continuing },
    );
    const leftMs = waitBudget(ctx, input.wait_seconds) * 1000 - (clock.now() - started);
    const parts = await within(
      series,
      Math.max(SERIES_GRACE_MS, leftMs),
      input.all_parts ? "其他分 P 还在提交，稍后可用 list_videos 查看。" : null,
    );
    const { video, next } = held;
    const done = next === "read";
    const outcome = own
      ? "用户发来的是这个视频在 Verbatim 里的页面"
      : resubmitted
        ? `这个视频在库里，上次转录没有成功，这次已经重新${done ? "转录完成" : "提交转录"}`
        : reused
          ? done
            ? "这个视频已经在库里，直接复用"
            : "这个视频已经在库里，没有重复提交"
          : done
            ? "已转录完成"
            : "已提交转录";
    // The moment the link points at is likely what the question is about.
    const pointed =
      own?.ms == null
        ? []
        : [
            `链接指向 ${stamp(ctx.publicOrigin, video, own.ms)}：问题多半和那一段有关，可用 get_transcript（video_id: \`${video.id}\`，from_seconds=${Math.floor(own.ms / 1000)}）从那里读。`,
          ];
    const answer = await heldAnswer(ctx, held, [
      `${outcome}：**${oneLine(video.title)}**`,
      `video_id: \`${video.id}\` · 状态：${transcriptLabel(video.transcript)}`,
      `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
      ...(parts ? [parts] : []),
      ...pointed,
      ...(done ? [`笔记：${notesAdvice(ctx.publicOrigin, video.notes)}`] : []),
    ]);
    return { text: answer.text, structured: { ...answer.structured, reused, resubmitted } };
  },

  async get_video_status(ctx, input, call) {
    const held = await holdOn(ctx, input.video_id, waitBudget(ctx, input.wait_seconds), call);
    const { video, next } = held;
    return heldAnswer(ctx, held, [
      `**${oneLine(video.title)}**`,
      `- 转录：${transcriptLabel(video.transcript)}`,
      `- 笔记：${next === "read" ? notesAdvice(ctx.publicOrigin, video.notes) : notesLabel(video.notes)}`,
      `- 来源：${videoFacts(video)}`,
      `- 详情页：${detailLink(ctx.publicOrigin, video.id)}`,
    ]);
  },

  async get_video_notes(ctx, input) {
    const video = await ctx.library.getVideo(ctx.userId, input.video_id);
    // The transcript there is, also while it is being made again: the old one stays until the
    // new one replaces it, and a page names its revision.
    if (video.transcript.state !== "ready" && video.transcriptInfo === null) {
      throw notReady(ctx, video);
    }
    let notes: Notes;
    try {
      notes = await ctx.library.notes(ctx.userId, video.id);
    } catch (error) {
      // No readable notes yet: say why, from the notes state, instead of a bare not_found.
      if (!(error instanceof DomainError) || !["not_found", "conflict"].includes(error.code)) {
        throw error;
      }
      throw new ToolFailure(
        `「${oneLine(video.title)}」现在没有可读的 AI 笔记：${notesAdvice(ctx.publicOrigin, video.notes)}。原文用 get_transcript 读（video_id: \`${video.id}\`）。`,
      );
    }
    const markdown = linkTimestamps(ctx.publicOrigin, notes.markdown, video);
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
    // The transcript there is, also while it is being made again: the old one stays until the
    // new one replaces it, and a page names its revision.
    if (video.transcript.state !== "ready" && video.transcriptInfo === null) {
      // A first transcript still being made: what is recognised of it so far, said for what it
      // is, so that an answer that could not wait for it can still read on.
      const range = { fromMs, toMs, maxChars: input.max_chars };
      const partial =
        input.expected_revision === undefined ? soFarReading(ctx, video, range) : null;
      if (partial) return { text: partial.text, structured: partial.structured };
      throw notReady(ctx, video);
    }

    if (
      input.expected_revision !== undefined &&
      video.transcriptInfo?.revision !== input.expected_revision
    )
      throw revisionChanged();
    return readTranscript(ctx, video, { fromMs, toMs, maxChars: input.max_chars });
  },
  get_video_context: videoContext,
  get_series: getSeries,
  async retry_transcription(ctx, input) {
    const detail = await ctx.library.getVideo(ctx.userId, input.video_id);
    // What is asked for now is waited for with a turn's whole budget.
    ctx.waitSeries?.delete(seriesKey(ctx, detail.id));
    const active = inProgress(detail);
    if (!active && !detail.transcribeAgain)
      throw new ToolFailure(
        `无法重新转录：服务器上已经没有这个视频的音频，也不能直接抓取它的来源。下一步：${handOverAgain(ctx.publicOrigin, detail.platform)}`,
      );
    let reused = active;
    const video = active
      ? detail
      : await ctx.library.retry(ctx.userId, detail.id).catch(async (error: unknown) => {
          if (error instanceof DomainError && error.code === "conflict") {
            const current = await ctx.library.getVideo(ctx.userId, detail.id);
            if (inProgress(current)) {
              reused = true;
              return current;
            }
          }
          if (error instanceof DomainError && error.code === "limit_reached") {
            throw new ToolFailure(activeLimitText(await activeTranscriptions(ctx)));
          }
          throw error;
        });
    return {
      text: [
        `${reused ? "复用正在处理的转录任务，没有再提交，不会多计费" : "已请求重新转录"}：${oneLine(video.title)}。`,
        ...(reused ? [] : [retryCost(detail)]),
        `下一步：${reused ? "" : "把上面这些告诉用户，然后"}调用 get_video_status（video_id: \`${video.id}\`），它会等待转录并报告进度；若失败先解释原因，不要无限重试。`,
      ].join("\n"),
      structured: { video: toMcpVideo(video), reused },
    };
  },
  async generate_video_notes(ctx, input) {
    const detail = await ctx.library.getVideo(ctx.userId, input.video_id);
    if (detail.transcript.state !== "ready") throw notReady(ctx, detail);
    if (detail.notes.state === "unconfigured")
      throw new ToolFailure(
        `尚未配置写笔记的模型，无法生成笔记。请用户先在 Verbatim 设置里配好写笔记的模型：${settingsLink(ctx.publicOrigin)}；已有转录可用 get_transcript 阅读。`,
      );
    const active = detail.notes.state === "queued" || detail.notes.state === "generating";
    const video = active ? detail : await ctx.library.regenerateNotes(ctx.userId, detail.id);
    return {
      text: `${active ? "笔记已经在生成，没有重复提交" : "已请求生成笔记"}：${oneLine(video.title)}。过一会儿用 get_video_notes 读，还没好时它会说明；这期间可以照常用 get_transcript 读原文回答。`,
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
      "用户说传好后，调用 get_upload_link（带这个 link_id）：它会等文件传完、接着等转录，并告诉你下一步。",
    ];
    return {
      text: lines.join("\n"),
      structured: { url, link_id: link.id, expires_at: link.expiresAt },
    };
  },

  async get_upload_link(ctx, input, call) {
    // One budget for the whole call, as in transcribe_video: first for the file to arrive (the
    // person's part), then for its transcript (the server's).
    const clock = ctx.clock ?? systemClock;
    const started = clock.now();
    const budget = waitBudget(ctx, input.wait_seconds);
    const report = call?.progress ? progressReporter(call.progress) : undefined;
    const uploadingMs = () => ctx.pipeline.uploadingMs(ctx.userId, input.link_id);
    const linkSeries = `${ctx.userId}:link:${input.link_id}`;
    const link = await pollUntil({
      read: () =>
        ctx.uploadLinks.status(ctx.userId, input.link_id).catch((error: unknown) => {
          if (error instanceof DomainError && error.code === "not_found") {
            throw new ToolFailure(
              "找不到这个上传链接：link_id 不存在或不属于当前用户（过期几天后的链接会被清除）。需要的话用 create_upload_link 新建一个。",
            );
          }
          throw error;
        }),
      settled: (reading) => reading.state !== "open",
      waitSeconds: budget,
      signal: call?.signal,
      stop: ctx.stopping,
      clock: ctx.clock,
      onRead: report
        ? async (reading) => {
            if (reading.state === "open") {
              await report(uploadingMs() === null ? "等待上传" : "正在上传", 0);
            }
          }
        : undefined,
    });
    const where = { state: link.state, expires_at: link.expiresAt };
    const nothing = { video: null, eta_seconds: null, eta_basis: null, transcript: null };
    const again = `get_upload_link（link_id: \`${input.link_id}\`）`;
    if (link.state === "open") {
      const sinceMs = uploadingMs();
      if (sinceMs === null) {
        // Nothing has reached the server, which is not to say the person has not started: the
        // page first takes the sound out of the file on their device, and a big file takes time.
        return {
          text: `还没收到文件（链接到 ${link.expiresAt} 前有效）。上传页会先在用户的设备上把声音提取出来（页面上显示「正在提取声音」），然后才开始上传，文件大的话这一步要一会儿。下一步：告诉用户还没收到；如果页面显示正在处理，等它显示「已交给 Verbatim」再说一声；还没选文件的话，请他打开链接选一个视频或音频文件。这一轮不要再等。`,
          structured: { ...where, uploading: false, ...nothing, next: "upload" as const },
        };
      }
      // A server that is restarting is not called again in this turn: the call would find nobody
      // there, and DeepTutor loses its connection for half a minute over it.
      if (ctx.stopping?.aborted) {
        return {
          text: `文件正在上传，还没有传完。服务器正在重启（更新版本），这次没有接着等。下一步：这一轮不要再调用 Verbatim 的工具；告诉用户服务器正在更新，请他一分钟后看一下上传页面：传断了就点「重试」，显示「已交给 Verbatim」后再说一声；他回来后调用 ${again}。`,
          structured: { ...where, uploading: true, ...nothing, next: "upload" as const },
        };
      }
      // The same patience as for a transcript: past it, how long is the person's to say. And no
      // more calls than the turn can make for it, however the upload is going.
      const calls = ctx.waitSeries ? seriesCall(ctx.waitSeries, linkSeries, clock.now(), false) : 1;
      if (1 + WAITS_AHEAD - calls <= 0) {
        return {
          text: "文件还在上传，这一轮等不到它传完了。下一步：告诉用户文件还在传，请他等上传页显示「已交给 Verbatim」后再说一声；这一轮不要再等。",
          structured: { ...where, uploading: true, ...nothing, next: "upload" as const },
        };
      }
      const waiting = sinceMs <= LONG_ETA_SECONDS * 1000;
      const since = etaText(sinceMs / 1000);
      return {
        text: waiting
          ? `文件正在上传，还没有传完。下一步：现在就再调用 ${again}，它会接着等文件传完和转录。`
          : `文件约 ${since}前开始上传，还没有传完。下一步：请用户看一下上传页面是不是还在传（文件大、网络慢会久一些；页面关掉了就要重新传），传完后说一声；这一轮不要再等。`,
        structured: {
          ...where,
          uploading: true,
          ...nothing,
          next: waiting ? ("wait" as const) : ("upload" as const),
        },
      };
    }
    if (link.state === "expired") {
      return {
        text: `这个上传链接已经过期（${link.expiresAt}），没有传上文件。下一步：用户还要上传的话，用 create_upload_link 新建一个给他。`,
        structured: { ...where, uploading: false, ...nothing, next: "upload" as const },
      };
    }
    const gone = {
      text: "这个链接已经用过，但它生成的视频后来被删除了。下一步：用户还要转录的话，用 create_upload_link 新建一个给他重新上传。",
      structured: { ...where, uploading: false, ...nothing, next: "upload" as const },
    };
    if (link.videoId === null) return gone;
    let held: Held;
    try {
      const spentSeconds = (clock.now() - started) / 1000;
      carrySeries(ctx, linkSeries, link.videoId);
      held = await holdOn(ctx, link.videoId, Math.max(0, budget - spentSeconds), call, report);
    } catch (error) {
      if (error instanceof DomainError && error.code === "not_found") return gone;
      throw error;
    }
    const { video, next } = held;
    const answer = await heldAnswer(ctx, held, [
      `用户已经通过链接上传：**${oneLine(video.title)}**`,
      `video_id: \`${video.id}\` · 状态：${transcriptLabel(video.transcript)}`,
      `详情页：${detailLink(ctx.publicOrigin, video.id)}`,
      ...(next === "read" ? [`笔记：${notesAdvice(ctx.publicOrigin, video.notes)}`] : []),
    ]);
    return { text: answer.text, structured: { ...where, uploading: false, ...answer.structured } };
  },
};
