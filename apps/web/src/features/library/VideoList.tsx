import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { VideoSummary } from "@verbatim/contract";
import { api } from "../../api/client";
import { describeError, isSettingsProblem } from "../../api/errors";
import { applySummary, videosQuery } from "../../api/queries";
import { ErrorNote, Loading, Pill, ProgressBar } from "../../components/common";
import { toast } from "../../components/toast";
import {
  formatDuration,
  formatRelative,
  notesLabel,
  notesTone,
  platformLabel,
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
          conflict: "这个视频已经不在失败状态了",
          limit_reached: `同时最多 ${maxActive ?? 3} 个视频在转录，等其中一个完成后再重试`,
        }),
      );
      void queryClient.invalidateQueries({ queryKey: videosQuery.queryKey });
    },
  });
}

function VideoRow({
  video,
  onRetry,
  retrying,
}: {
  video: VideoSummary;
  onRetry: (id: string) => void;
  retrying: boolean;
}) {
  const queryClient = useQueryClient();
  const t = video.transcript;
  const n = video.notes;
  return (
    <li className="video-row">
      <div className="video-main">
        <Link to="/videos/$id" params={{ id: video.id }} className="video-title">
          {video.title || "（无标题）"}
        </Link>
        <div className="video-meta muted small-text">
          <span>{platformLabel[video.platform]}</span>
          {video.durationMs !== null ? <span>{formatDuration(video.durationMs)}</span> : null}
          <span>{formatRelative(video.createdAt)}</span>
        </div>
        <div className="video-status">
          <Pill tone={transcriptTone(t)}>{transcriptLabel(t)}</Pill>
          {t.state === "ready" ? <Pill tone={notesTone(n)}>{notesLabel(n)}</Pill> : null}
          {n.state === "unconfigured" && t.state === "ready" ? (
            <Link to="/settings" hash="providers" className="small-text">
              去配置
            </Link>
          ) : null}
        </div>
        {t.state === "transcribing" ? (
          <ProgressBar value={t.progress} label="转录进度" />
        ) : n.state === "generating" ? (
          <ProgressBar value={n.progress} label="笔记进度" />
        ) : null}
      </div>
      <div className="video-actions">
        {t.state === "failed" ? (
          <>
            {isSettingsProblem(t.error.code) ? (
              <Link to="/settings" hash="providers" className="button small">
                去设置
              </Link>
            ) : null}
            <button
              type="button"
              className="small"
              disabled={retrying}
              onClick={() => onRetry(video.id)}
            >
              {retrying ? "重试中…" : "重试"}
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="small subtle"
          onClick={() => scheduleDelete(queryClient, video.id, video.title)}
        >
          删除
        </button>
      </div>
    </li>
  );
}

export function VideoList({ maxActive }: { maxActive: number | undefined }) {
  const list = useInfiniteQuery(videosQuery);
  const pendingDeletes = usePendingDeletes();
  const retry = useRetry(maxActive);

  if (list.isPending) return <Loading />;
  if (list.isLoadingError)
    return <ErrorNote message={describeError(list.error)} onRetry={() => void list.refetch()} />;

  const videos = list.data.pages.flatMap((p) => p.items).filter((v) => !pendingDeletes.has(v.id));
  if (videos.length === 0) {
    return (
      <div className="empty card">
        <p>还没有视频。</p>
        <p className="muted">粘贴一个 B 站或公开音视频链接，或者上传本地文件开始。</p>
      </div>
    );
  }
  return (
    <>
      {list.isRefetchError ? (
        <ErrorNote
          message={`刷新失败：${describeError(list.error)}`}
          onRetry={() => void list.refetch()}
        />
      ) : null}
      <ul className="video-list">
        {videos.map((v) => (
          <VideoRow
            key={v.id}
            video={v}
            onRetry={(id) => retry.mutate(id)}
            retrying={retry.isPending && retry.variables === v.id}
          />
        ))}
      </ul>
      {list.hasNextPage ? (
        <div className="center">
          <button
            type="button"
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
