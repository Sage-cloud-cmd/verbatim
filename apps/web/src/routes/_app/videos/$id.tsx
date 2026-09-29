import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useRef, useState } from "react";
import { describeError, isApiError } from "../../../api/errors";
import { limitsQuery, videoQuery } from "../../../api/queries";
import { ErrorNote, Loading } from "../../../components/common";
import { toast } from "../../../components/toast";
import { DetailHeader } from "../../../features/detail/DetailHeader";
import { Notes } from "../../../features/detail/Notes";
import {
  Player,
  type PlayerControl,
  unsupportedSeekMessage,
} from "../../../features/detail/Player";
import { Transcript } from "../../../features/detail/Transcript";
import { undoDelete, usePendingDeletes } from "../../../features/library/deleteQueue";
import { useRetry } from "../../../features/library/VideoList";

type DetailSearch = { t?: number };

export const Route = createFileRoute("/_app/videos/$id")({
  validateSearch: (search: Record<string, unknown>): DetailSearch => {
    const t = Number(search.t);
    return Number.isFinite(t) && t >= 0 ? { t: Math.floor(t) } : {};
  },
  loader: ({ context, params }) => context.queryClient.ensureQueryData(videoQuery(params.id)),
  component: DetailPage,
  pendingComponent: () => (
    <main className="page">
      <Loading />
    </main>
  ),
  errorComponent: ({ error, reset }) => (
    <main className="page narrow">
      {isApiError(error, "not_found") ? (
        <>
          <h1>视频不存在</h1>
          <p className="muted">可能已被删除，或者链接不对。</p>
        </>
      ) : (
        <ErrorNote message={describeError(error)} onRetry={reset} />
      )}
      <p>
        <Link to="/">回到视频库</Link>
      </p>
    </main>
  ),
});

function DetailPage() {
  const { id } = Route.useParams();
  const { t } = Route.useSearch();
  const video = useQuery(videoQuery(id));
  const limits = useQuery(limitsQuery).data;
  const retry = useRetry(limits?.maxActiveJobsPerUser);
  const pendingDeletes = usePendingDeletes();
  const control = useRef<PlayerControl | null>(null);
  const [position, setPosition] = useState<number | null>(t ?? null);
  const [pane, setPane] = useState<"transcript" | "notes">("transcript");

  const onControl = useCallback((c: PlayerControl | null) => {
    control.current = c;
  }, []);

  const seek = useCallback((ms: number) => {
    setPosition(ms);
    const result = control.current?.seek(ms) ?? "unsupported";
    if (result === "unsupported") toast.info(unsupportedSeekMessage(control.current?.kind, ms));
  }, []);

  if (!video.data) return null;
  const v = video.data;

  if (pendingDeletes.has(v.id)) {
    return (
      <main className="page narrow">
        <p>这个视频正在删除。</p>
        <button type="button" onClick={() => undoDelete(v.id)}>
          撤销删除
        </button>
      </main>
    );
  }

  return (
    <main className="page detail">
      <p className="back">
        <Link to="/">← 视频库</Link>
      </p>
      {video.isRefetchError ? (
        <ErrorNote
          message={`刷新失败：${describeError(video.error)}`}
          onRetry={() => void video.refetch()}
        />
      ) : null}
      <DetailHeader video={v} />
      <div className="detail-grid" data-pane={pane}>
        <div className="area-player">
          <Player video={v} initialMs={t} onControl={onControl} onPosition={setPosition} />
        </div>
        <div className="pane-switch" role="tablist" aria-label="内容">
          <button
            type="button"
            role="tab"
            aria-selected={pane === "transcript"}
            onClick={() => setPane("transcript")}
          >
            转录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={pane === "notes"}
            onClick={() => setPane("notes")}
          >
            笔记
          </button>
        </div>
        <div className="area-transcript">
          <Transcript
            video={v}
            activeMs={position}
            scrollToMs={t}
            onSeek={seek}
            onRetry={() => retry.mutate(v.id)}
            retrying={retry.isPending}
          />
        </div>
        <div className="area-notes">
          <Notes video={v} onSeek={seek} />
        </div>
      </div>
    </main>
  );
}
