import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { VideoSummary } from "@verbatim/contract";
import { api } from "../../api/client";
import { describeError, isApiError, isSettingsProblem } from "../../api/errors";
import { applySummary, videosQuery } from "../../api/queries";
import { ErrorNote, ProgressBar, Tag, TitleTags } from "../../components/common";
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
      void queryClient.invalidateQueries({ queryKey: videosQuery.queryKey });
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
      void queryClient.invalidateQueries({ queryKey: videosQuery.queryKey });
    },
  });
}

function VideoRow({
  video,
  gone,
  first,
  onRetry,
  retrying,
  onGenerate,
  generating,
}: {
  video: VideoSummary;
  /** Deleted, waiting out the undo window: folded away but still in the list. */
  gone: boolean;
  first: boolean;
  onRetry: (id: string) => void;
  retrying: boolean;
  onGenerate: (id: string) => void;
  generating: boolean;
}) {
  const queryClient = useQueryClient();
  const title = splitHashtags(video.title);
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
            <TitleTags tags={title.tags} />
          </Link>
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

export function VideoList({ maxActive }: { maxActive: number | undefined }) {
  const list = useInfiniteQuery(videosQuery);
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

  const videos = list.data.pages.flatMap((p) => p.items);
  const firstShown = videos.find((v) => !pendingDeletes.has(v.id))?.id;
  const offline = isApiError(list.error, "network");

  return (
    <>
      <section className="list" aria-label="全部视频">
        {list.isRefetchError ? (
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
        ) : null}
        {videos.map((v) => (
          <VideoRow
            key={v.id}
            video={v}
            gone={pendingDeletes.has(v.id)}
            first={v.id === firstShown}
            onRetry={(id) => retry.mutate(id)}
            retrying={retry.isPending && retry.variables === v.id}
            onGenerate={(id) => generate.mutate(id)}
            generating={generate.isPending && generate.variables === v.id}
          />
        ))}
      </section>
      {list.hasNextPage ? (
        <div className="list-more">
          <button
            type="button"
            className="btn btn-card"
            onClick={() => void list.fetchNextPage()}
            disabled={list.isFetchingNextPage}
          >
            {list.isFetchingNextPage ? "加载中…" : "加载更多"}
          </button>
        </div>
      ) : null}
    </>
  );
}
