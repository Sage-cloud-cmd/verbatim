import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { LibraryCategory, LibrarySort, VideoSummary } from "@verbatim/contract";
import { api } from "../../api/client";
import { describeError, isApiError, isSettingsProblem } from "../../api/errors";
import { applySummary, keys, videosQuery } from "../../api/queries";
import { ErrorNote, ProgressBar, Tag } from "../../components/common";
import { Icon } from "../../components/Icon";
import { toast } from "../../components/toast";
import {
  formatDuration,
  formatRelative,
  notesIcon,
  notesLabel,
  notesTone,
  platformLabel,
  shortTitle,
  splitHashtags,
  transcriptIcon,
  transcriptLabel,
  transcriptTone,
} from "../../lib/format";
import { scheduleDelete, usePendingDeletes } from "./deleteQueue";
import { groupByAdded, shownTags } from "./shelf";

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
          limit_reached: `同时最多 ${maxActive ?? 3} 个视频在转录，等其中一个完成后再重试`,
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
          validation_failed: "还没有配置 LLM，请先到设置里填写",
          limit_reached: "操作太频繁，请稍后再试",
        }),
      );
      void queryClient.invalidateQueries({ queryKey: keys.videos });
    },
  });
}

function VideoRow({
  video,
  gone,
  first,
  category,
  onPickTag,
  onRetry,
  retrying,
  onGenerate,
  generating,
}: {
  video: VideoSummary;
  /** Deleted, waiting out the undo window: folded away but still in the list. */
  gone: boolean;
  first: boolean;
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
  const hashtags = shownTags(title.tags, category);
  const t = video.transcript;
  const n = video.notes;
  const progress =
    t.state === "transcribing" ? t.progress : n.state === "generating" ? n.progress : null;

  return (
    <div className="row-fold" data-gone={gone} inert={gone}>
      <div className="row-clip">
        <div className="row" data-first={first}>
          <Link
            to="/videos/$id"
            params={{ id: video.id }}
            className="row-title"
            title={video.title}
          >
            {title.text || "（无标题）"}
          </Link>
          {hashtags.shown.length > 0 ? (
            <div className="row-hashtags">
              {hashtags.shown.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="row-hashtag"
                  aria-pressed={tag === category}
                  title={`只看 ${tag}`}
                  onClick={() => onPickTag(tag)}
                >
                  {tag}
                </button>
              ))}
              {hashtags.rest.length > 0 ? (
                <span className="row-hashtag-more" title={hashtags.rest.join(" ")}>
                  +{hashtags.rest.length}
                </span>
              ) : null}
            </div>
          ) : null}
          <div className="row-meta">
            <span>{platformLabel[video.platform]}</span>
            {video.durationMs !== null ? (
              <span className="tabular">{formatDuration(video.durationMs)}</span>
            ) : null}
            <span>{formatRelative(video.createdAt)}</span>
          </div>
          <div className="row-tags">
            <Tag tone={transcriptTone(t)} icon={transcriptIcon(t)}>
              {transcriptLabel(t)}
            </Tag>
            {t.state !== "failed" ? (
              <Tag tone={notesTone(n)} icon={notesIcon(n)}>
                {notesLabel(n)}
              </Tag>
            ) : null}
            {t.state === "ready" && n.state === "unconfigured" ? (
              <Link to="/settings" hash="providers" className="row-link">
                去配置
              </Link>
            ) : null}
          </div>
          {progress !== null ? (
            <ProgressBar
              className="row-bar"
              value={progress}
              label={t.state === "transcribing" ? "转录进度" : "笔记进度"}
            />
          ) : null}
          <div className="row-acts">
            {t.state === "failed" ? (
              <>
                {isSettingsProblem(t.error.code) ? (
                  <Link to="/settings" hash="providers" className="btn btn-gray btn-sm">
                    去设置
                  </Link>
                ) : null}
                <button
                  type="button"
                  className="btn btn-tinted btn-sm"
                  disabled={retrying}
                  onClick={() => onRetry(video.id)}
                >
                  <Icon name="refresh" />
                  {retrying ? "重试中…" : "重试"}
                </button>
              </>
            ) : null}
            {t.state === "ready" && n.state === "none" ? (
              <button
                type="button"
                className="btn btn-tinted btn-sm"
                disabled={generating}
                onClick={() => onGenerate(video.id)}
              >
                <Icon name="auto_awesome" />
                生成笔记
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-btn danger-hover row-del"
            aria-label={`删除「${shortTitle(video.title)}」`}
            title="删除"
            onClick={() => scheduleDelete(queryClient, video.id, video.title)}
          >
            <Icon name="delete" />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * One category of the library in one order: time groups (今天 / 本周 / 更早, or 按时长), each a
 * list card, then 加载更多 while the server has more.
 */
export function VideoList({
  maxActive,
  category,
  sort,
  onPickTag,
}: {
  maxActive: number | undefined;
  category: LibraryCategory | undefined;
  sort: LibrarySort;
  onPickTag: (tag: string) => void;
}) {
  const list = useInfiniteQuery(videosQuery(category, sort));
  const pendingDeletes = usePendingDeletes();
  const retry = useRetry(maxActive);
  const generate = useGenerateNotes();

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
  const videos = pages.flatMap((p) => p.items);
  const live = (v: VideoSummary) => !pendingDeletes.has(v.id);
  const shown = videos.filter(live).length;
  // The server still counts a deleted video until this list is fetched again without it.
  const total = Math.max(shown, (pages.at(-1)?.total ?? 0) - (videos.length - shown));
  // While another order loads, the old list stays up in its own grouping.
  const groups = groupByAdded(videos, pages[0]?.sort ?? sort, new Date());
  const offline = isApiError(list.error, "network");

  return (
    <>
      {list.isRefetchError ? (
        <div className="list">
          <div className="list-alert" role="status">
            <Icon name="cloud_off" />
            <span>
              {offline
                ? "刷新失败：连不上服务器。下面是上次加载的内容。"
                : `刷新失败：${describeError(list.error)}`}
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
        <p className="shelf-empty">这个分类下还没有视频。</p>
      ) : (
        <div className="shelf-groups" aria-busy={list.isPlaceholderData}>
          {groups.map((group) => {
            const count = group.items.filter(live).length;
            const first = group.items.find(live)?.id;
            return (
              <section
                // Per list: only a delete inside this list should animate a group away.
                key={`${category ?? ""}/${sort}/${group.key}`}
                className="shelf-group"
                data-gone={count === 0}
                inert={count === 0}
                aria-label={group.label}
              >
                <div className="row-clip">
                  <div className="shelf-group-head">
                    <h2>{group.label}</h2>
                    <span className="tabular">{count} 个</span>
                  </div>
                  <div className="list">
                    {group.items.map((v) => (
                      <VideoRow
                        key={v.id}
                        video={v}
                        gone={!live(v)}
                        first={v.id === first}
                        category={category}
                        onPickTag={onPickTag}
                        onRetry={(id) => retry.mutate(id)}
                        retrying={retry.isPending && retry.variables === v.id}
                        onGenerate={(id) => generate.mutate(id)}
                        generating={generate.isPending && generate.variables === v.id}
                      />
                    ))}
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}
      {list.hasNextPage ? (
        <div className="list-more">
          <button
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
