import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { LibraryCategory, LibraryItem, LibrarySort, VideoSummary } from "@verbatim/contract";
import type { CSSProperties } from "react";
import { api } from "../../api/client";
import { describeError, isApiError, isSettingsProblem } from "../../api/errors";
import { itemKey } from "../../api/items";
import { activeVideosQuery, applySummary, keys, videosQuery } from "../../api/queries";
import { ErrorNote } from "../../components/common";
import { Icon, type IconName } from "../../components/Icon";
import { toast } from "../../components/toast";
import {
  cardFailure,
  formatDuration,
  formatRelative,
  isInProgress,
  notesIcon,
  notesLabel,
  notesTone,
  platformLabel,
  ringShare,
  shortTitle,
  splitHashtags,
  type Tone,
  transcriptLabel,
  WORKER_DOWN,
} from "../../lib/format";
import { useWorkerDown } from "../../lib/useWorkerDown";
import { CoverImage } from "./Cover";
import { scheduleDelete, usePendingDeletes } from "./deleteQueue";
import { SeriesCard } from "./SeriesCard";
import { shownTags } from "./shelf";
import { useLoadMoreInView } from "./useLoadMoreInView";

export function useRetry(maxActive: number | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api("retryVideo", { params: { id } }),
    onSuccess: (summary) => {
      applySummary(queryClient, summary);
      toast.success("已重新排队");
    },
    onError: (e) => {
      toast.error(
        describeError(e, {
          conflict: "转录还在进行，完成后才能重新转录",
          limit_reached: `最多同时转 ${maxActive ?? 60} 个，请等前面的转完`,
        }),
      );
      void queryClient.invalidateQueries({ queryKey: keys.videos });
    },
  });
}

function useGenerateNotes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api("regenerateNotes", { params: { id } }),
    onSuccess: (summary) => applySummary(queryClient, summary),
    onError: (e) => {
      toast.error(
        describeError(e, {
          conflict: "现在不能生成笔记：转录还没完成，或笔记已在生成",
          validation_failed: "请先在设置里配写笔记的模型",
          limit_reached: "操作太频繁，请稍后再试",
        }),
      );
      void queryClient.invalidateQueries({ queryKey: keys.videos });
    },
  });
}

type CardAction = "settings" | "retry" | "configure" | "generate" | "retryNotes";

/** The same words as the video's own page: 重新转录 and 重新生成 there are these two. */
const cardActionLabel: Record<"retry" | "generate" | "retryNotes", string> = {
  retry: "重新转录",
  generate: "生成笔记",
  retryNotes: "重新生成",
};

/**
 * The line under a card's added time: where the notes stand (or why the transcript failed), as an
 * icon and words in the state's colour, then what can be done about it as text links.
 */
function cardStatus(
  video: VideoSummary,
  workerDown: boolean,
): {
  icon: IconName;
  text: string;
  tone: Tone;
  actions: CardAction[];
} {
  const t = video.transcript;
  const n = video.notes;
  if (t.state === "failed") {
    return {
      icon: "error",
      text: cardFailure("转录失败", t.error, transcriptLabel(t)),
      tone: "error",
      actions: isSettingsProblem(t.error.code) ? ["settings", "retry"] : ["retry"],
    };
  }
  switch (n.state) {
    case "waiting":
      return { icon: "hourglass_empty", text: "转录完成后生成笔记", tone: "neutral", actions: [] };
    case "none":
      return { icon: "edit_note", text: "还没有笔记", tone: "neutral", actions: ["generate"] };
    case "unconfigured":
      return { icon: "key", text: "未配置笔记模型", tone: "neutral", actions: ["configure"] };
    case "ready":
      return {
        icon: notesIcon(n),
        text: n.stale ? "笔记可能过时" : notesLabel(n),
        tone: n.stale ? "warn" : "neutral",
        actions: [],
      };
    case "failed":
      return {
        icon: "error",
        text: cardFailure("笔记生成失败", n.error, notesLabel(n)),
        tone: "error",
        actions: isSettingsProblem(n.error.code) ? ["settings", "retryNotes"] : ["retryNotes"],
      };
    default:
      return {
        icon: notesIcon(n),
        // Notes wait on the same worker as transcripts.
        text: n.state === "queued" && workerDown ? WORKER_DOWN : notesLabel(n),
        tone: notesTone(n),
        actions: [],
      };
  }
}

/** What covers the picture while the transcript is on its way, or when it failed. */
function CoverState({ video, workerDown }: { video: VideoSummary; workerDown: boolean }) {
  const t = video.transcript;
  if (t.state === "failed") {
    return (
      <span className="cover-failed">
        <Icon name="error" />
      </span>
    );
  }
  if (t.state !== "queued" && t.state !== "fetching" && t.state !== "transcribing") return null;
  return (
    <span className="cover-busy">
      <span
        className="cover-ring"
        data-spin={t.state === "fetching"}
        style={{ "--share": `${ringShare(t) * 3.6}deg` } as CSSProperties}
      >
        <span>
          <Icon
            name={
              t.state === "queued"
                ? "schedule"
                : t.state === "fetching"
                  ? "downloading"
                  : "graphic_eq"
            }
          />
        </span>
      </span>
      <span className="cover-busy-text">{transcriptLabel(t, workerDown)}</span>
    </span>
  );
}

function VideoCard({
  video,
  gone,
  workerDown,
  category,
  onPickTag,
  onRetry,
  retrying,
  onGenerate,
  generating,
}: {
  video: VideoSummary;
  /** Deleted, waiting out the undo window: faded out but still in the list. */
  gone: boolean;
  /** The server's worker is not running: what waits in the queue says so. */
  workerDown: boolean;
  /** The category being listed: its hashtag is highlighted under the title. */
  category: LibraryCategory | undefined;
  onPickTag: (tag: string) => void;
  onRetry: (id: string) => void;
  retrying: boolean;
  onGenerate: (id: string) => void;
  generating: boolean;
}) {
  const queryClient = useQueryClient();
  const title = splitHashtags(video.title);
  // A part of a series is named without its hashtags (its series' tag among them).
  const hashtags = shownTags(video.series ? [] : title.tags, category);
  const status = cardStatus(video, workerDown);
  const to = { to: "/videos/$id", params: { id: video.id } } as const;

  return (
    <article className="card" data-gone={gone} inert={gone}>
      <div className="card-cover">
        <Link {...to} className="card-cover-link" tabIndex={-1}>
          <CoverImage url={video.coverUrl} />
          <span className="cover-chip cover-platform">{platformLabel[video.platform]}</span>
          {video.durationMs !== null ? (
            <span className="cover-chip cover-duration">{formatDuration(video.durationMs)}</span>
          ) : null}
          <CoverState video={video} workerDown={workerDown} />
        </Link>
        <button
          type="button"
          className="card-del"
          aria-label={`删除「${shortTitle(video.title)}」`}
          title="删除"
          onClick={() => scheduleDelete(queryClient, video.id, video.title)}
        >
          <Icon name="delete" />
        </button>
      </div>
      <div className="card-text">
        <Link {...to} className="card-title" title={video.title}>
          {title.text || "（无标题）"}
        </Link>
        {hashtags.shown.length > 0 ? (
          <div className="card-tags">
            {hashtags.shown.map((tag) => (
              <button
                key={tag}
                type="button"
                className="card-tag"
                aria-pressed={tag === category}
                title={`只看 ${tag}`}
                onClick={() => onPickTag(tag)}
              >
                {tag}
              </button>
            ))}
            {hashtags.rest.length > 0 ? (
              <span title={hashtags.rest.join(" ")}>+{hashtags.rest.length}</span>
            ) : null}
          </div>
        ) : null}
        <span className="card-when">{formatRelative(video.createdAt)}</span>
        <div className="card-status">
          <span className="card-state" data-tone={status.tone}>
            <Icon name={status.icon} />
            {status.text}
          </span>
          {status.actions.map((action) =>
            action === "settings" || action === "configure" ? (
              <Link key={action} to="/settings" hash="providers" className="card-act">
                去设置
              </Link>
            ) : (
              <button
                key={action}
                type="button"
                className="card-act"
                disabled={action === "retry" ? retrying : generating}
                onClick={() => (action === "retry" ? onRetry : onGenerate)(video.id)}
              >
                {cardActionLabel[action]}
              </button>
            ),
          )}
        </div>
      </div>
    </article>
  );
}

/** A card being worked on: the video, or any part of the series. */
const isUnderWay = (item: LibraryItem) =>
  item.kind === "video" ? isInProgress(item.video) : item.series.parts.active > 0;

/**
 * One category of the library in one order: a single grid of cards (each says when it was added),
 * then 加载更多 while the server has more.
 */
export function VideoList({
  maxActive,
  category,
  sort,
  onPickTag,
  onShowAll,
}: {
  maxActive: number | undefined;
  category: LibraryCategory | undefined;
  sort: LibrarySort;
  onPickTag: (tag: string) => void;
  /** Leaves the category for the whole library. */
  onShowAll: () => void;
}) {
  const list = useInfiniteQuery(videosQuery(category, sort));
  // While a card here is being worked on, one small request every second and a half asks how
  // the videos under way are doing; the lists themselves are not fetched again until one is done.
  // A series' card counts its parts under way: they are followed the same way.
  const underWay = list.data?.pages.some((p) => p.items.some(isUnderWay)) ?? false;
  useQuery({ ...activeVideosQuery, enabled: underWay });
  const workerDown = useWorkerDown(underWay);
  const pendingDeletes = usePendingDeletes();
  const retry = useRetry(maxActive);
  const generate = useGenerateNotes();
  // 加载更多 presses itself when it comes into view; after a failed page it waits to be pressed.
  const more = useLoadMoreInView<HTMLButtonElement>(
    list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError,
    () => void list.fetchNextPage(),
  );

  if (list.isPending) {
    return (
      <section className="list">
        <p className="list-line loading">加载中…</p>
      </section>
    );
  }
  if (list.isLoadingError) {
    return (
      <section className="list">
        <div className="list-line">
          <ErrorNote message={describeError(list.error)} onRetry={() => void list.refetch()} />
        </div>
      </section>
    );
  }

  const pages = list.data.pages;
  const items = pages.flatMap((p) => p.items);
  const live = (item: LibraryItem) => item.kind !== "video" || !pendingDeletes.has(item.video.id);
  const shown = items.filter(live).length;
  // The server still counts a deleted video until this list is fetched again without it.
  const total = Math.max(shown, (pages.at(-1)?.total ?? 0) - (items.length - shown));
  const offline = isApiError(list.error, "network");

  return (
    <>
      {list.isRefetchError ? (
        <div className="list">
          <div className="list-alert" role="status">
            <Icon name="cloud_off" />
            <span>
              {offline ? "刷新失败，下面是上次的内容" : `刷新失败：${describeError(list.error)}`}
            </span>
            {offline ? null : (
              <button
                type="button"
                className="btn btn-card btn-sm"
                onClick={() => void list.refetch()}
              >
                重试
              </button>
            )}
          </div>
        </div>
      ) : null}
      {shown === 0 && !list.hasNextPage ? (
        category === "active" || category === "failed" ? (
          // What was here finished or was retried, so it left this category: that is not "none".
          <div className="shelf-empty">
            <p>这里的都处理完了</p>
            <button type="button" className="btn btn-card" onClick={onShowAll}>
              看全部
            </button>
          </div>
        ) : (
          <p className="shelf-empty">这个分类下还没有视频。</p>
        )
      ) : (
        <div className="card-grid shelf-cards" aria-busy={list.isPlaceholderData}>
          {items.map((item) =>
            item.kind === "series" ? (
              <SeriesCard key={itemKey(item)} series={item.series} />
            ) : (
              <VideoCard
                key={itemKey(item)}
                video={item.video}
                gone={!live(item)}
                workerDown={workerDown}
                category={category}
                onPickTag={onPickTag}
                onRetry={(id) => retry.mutate(id)}
                retrying={retry.isPending && retry.variables === item.video.id}
                onGenerate={(id) => generate.mutate(id)}
                generating={generate.isPending && generate.variables === item.video.id}
              />
            ),
          )}
        </div>
      )}
      {list.hasNextPage ? (
        <div className="list-more">
          <button
            ref={more}
            type="button"
            className="btn btn-card"
            onClick={() => void list.fetchNextPage()}
            disabled={list.isFetchingNextPage}
          >
            {list.isFetchingNextPage ? "加载中…" : `已显示 ${shown} / ${total} · 加载更多`}
          </button>
        </div>
      ) : null}
    </>
  );
}
