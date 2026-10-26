import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { describeError, isApiError } from "../../../api/errors";
import {
  cachedSummary,
  fetchVideoAhead,
  limitsQuery,
  loadVideoPage,
  videoQuery,
} from "../../../api/queries";
import { ErrorNote, Loading } from "../../../components/common";
import { Icon } from "../../../components/Icon";
import { Segmented } from "../../../components/Segmented";
import { TopBarBack } from "../../../components/TopBar";
import { toast } from "../../../components/toast";
import { DetailBar, VideoHeading } from "../../../features/detail/DetailHeader";
import { Notes } from "../../../features/detail/Notes";
import {
  Player,
  type PlayerControl,
  unsupportedSeekMessage,
  wantsAudio,
} from "../../../features/detail/Player";
import {
  followNews,
  lastPane,
  noNews,
  notesTabLabel,
  openingPane,
  type Pane,
  rememberPane,
} from "../../../features/detail/pane";
import { type ScrollRequest, Transcript } from "../../../features/detail/Transcript";
import { paneScrollTarget, playerKnown, videoView } from "../../../features/detail/view";
import { undoDelete, usePendingDeletes } from "../../../features/library/deleteQueue";
import { useRetry } from "../../../features/library/VideoList";
import { SeriesSteps } from "../../../features/series/SeriesNav";
import { shortTitle } from "../../../lib/format";
import { useMediaQuery } from "../../../lib/useMediaQuery";
import { useTitle } from "../../../lib/useTitle";
import "../../../features/detail/detail.css";

type DetailSearch = { t?: number };

/** Below this width the page is one column (detail.css) and shows one of the two at a time. */
const NARROW = "(max-width: 1079px)";

export const Route = createFileRoute("/_app/videos/$id")({
  validateSearch: (search: Record<string, unknown>): DetailSearch => {
    const t = Number(search.t);
    return Number.isFinite(t) && t >= 0 ? { t: Math.floor(t) } : {};
  },
  // Nothing is waited for: the page opens at once on what a list already knows about the video,
  // while the video, its notes and its transcript are fetched side by side. A link to it about to
  // be followed (main.tsx: the pointer resting on it, the keyboard focus, a finger down) fetches
  // them ahead, so the click finds them there.
  loader: ({ context, params, preload }) => {
    if (preload) fetchVideoAhead(context.queryClient, params.id);
    else loadVideoPage(context.queryClient, params.id, true);
  },
  component: DetailPage,
});

function DetailPage() {
  const { id } = Route.useParams();
  const { t } = Route.useSearch();
  // Another video is another page: nothing of the last one's place or text carries over.
  return <VideoPage key={id} id={id} t={t} />;
}

function VideoPage({ id, t }: { id: string; t: number | undefined }) {
  const queryClient = useQueryClient();
  const video = useQuery(videoQuery(id));
  const limits = useQuery(limitsQuery).data;
  const retry = useRetry(limits?.maxActiveJobsPerUser);
  const pendingDeletes = usePendingDeletes();
  const control = useRef<PlayerControl | null>(null);
  const [position, setPosition] = useState<number | null>(t ?? null);
  const [pane, setPane] = useState<Pane>("transcript");
  // Opens where the person read last once the video is known (see `openingPane`), then the
  // switch is theirs. `news`: what the 笔记 switch says about notes being written.
  const [placed, setPlaced] = useState(false);
  const [news, setNews] = useState(noNews);
  const [scrollRequest, setScrollRequest] = useState<ScrollRequest | null>(
    t === undefined ? null : { ms: t, seq: 0, smooth: false },
  );

  const onControl = useCallback((c: PlayerControl | null) => {
    control.current = c;
  }, []);

  // "There is nothing to play" is said once on a page; the douyin player's note carries the time
  // to drag to, which is new each time.
  const toldNoPlayer = useRef(false);
  const seek = useCallback((ms: number) => {
    setPosition(ms);
    const result = control.current?.seek(ms) ?? "unsupported";
    if (result !== "unsupported") return;
    const kind = control.current?.kind;
    if (kind !== "douyin") {
      if (toldNoPlayer.current) return;
      toldNoPlayer.current = true;
    }
    toast.info(unsupportedSeekMessage(kind, ms));
  }, []);

  // On a narrow screen 转录 and 笔记 take turns in one scrolling page: each keeps its own place,
  // so switching to the other and back returns to the line that was being read.
  const narrow = useMediaQuery(NARROW);
  const switchBar = useRef<HTMLDivElement>(null);
  const places = useRef<Partial<Record<Pane, number>>>({});
  const arriving = useRef<{ pane: Pane; top: number } | null>(null);
  const shown = useRef(pane);
  shown.current = pane;
  const show = useCallback((next: Pane, toItsPlace = true) => {
    if (next === shown.current) return;
    places.current[shown.current] = window.scrollY;
    const bar = switchBar.current;
    // Where the two begin: under the switch once it has stuck below the top bar.
    const above = bar?.previousElementSibling?.getBoundingClientRect().bottom ?? 0;
    const stuckAt = bar ? Number.parseFloat(getComputedStyle(bar).top) || 0 : 0;
    const paneTop = window.scrollY + above - stuckAt;
    arriving.current = toItsPlace
      ? { pane: next, top: paneScrollTarget(places.current[next], window.scrollY, paneTop) }
      : null;
    setPane(next);
  }, []);
  // Once the other one is on the page (before it is painted), the page goes to its place.
  useLayoutEffect(() => {
    const place = arriving.current;
    arriving.current = null;
    if (place?.pane === pane) window.scrollTo({ top: place.top, behavior: "instant" });
  }, [pane]);

  // A timestamp in the notes also brings that paragraph of the transcript into view; on a narrow
  // screen, where the transcript is behind the notes, it comes forward at that paragraph.
  const seekFromNotes = useCallback(
    (ms: number) => {
      seek(ms);
      const behind = window.matchMedia(NARROW).matches;
      setScrollRequest((r) => ({ ms, seq: (r?.seq ?? 0) + 1, smooth: !behind }));
      if (behind) show("transcript", false);
    },
    [seek, show],
  );

  // Until the video itself has answered, the page is drawn from what a list holds about it.
  const view = videoView(video.data, video.data ? undefined : cachedSummary(queryClient, id));
  if (view && !placed) {
    setPlaced(true);
    const first = openingPane(lastPane(), t !== undefined, view.video.notes.state);
    if (first !== pane) setPane(first);
  }
  const latest = followNews(news, view?.video.notes.state, pane);
  if (latest !== news) setNews(latest);
  const gone = video.isLoadingError && isApiError(video.error, "not_found");
  useTitle(view ? shortTitle(view.video.title, 60) : gone ? "视频不存在" : null);

  if (video.isLoadingError || !view) {
    return (
      <main className="message-page">
        <TopBarBack label="返回视频库" />
        {!video.isLoadingError ? (
          <Loading />
        ) : isApiError(video.error, "not_found") ? (
          <>
            <span className="message-page-icon">
              <Icon name="video_library" />
            </span>
            <h1>视频不存在</h1>
            <p>可能已被删除，或者链接不对。</p>
          </>
        ) : (
          <ErrorNote message={describeError(video.error)} onRetry={() => void video.refetch()} />
        )}
        {video.isLoadingError ? (
          <Link to="/" className="btn btn-card">
            回到视频库
          </Link>
        ) : null}
      </main>
    );
  }
  const v = view.video;

  if (pendingDeletes.has(v.id)) {
    return (
      <main className="message-page">
        <TopBarBack label="返回视频库" />
        <span className="message-page-icon">
          <Icon name="delete" />
        </span>
        <h1>这个视频正在删除</h1>
        <p>几秒后就会删掉，现在还可以撤销。</p>
        <button type="button" className="btn btn-primary" onClick={() => undoDelete(v.id)}>
          撤销删除
        </button>
      </main>
    );
  }

  const stale = video.isRefetchError ? (
    <ErrorNote
      message={`刷新失败：${describeError(video.error)}`}
      onRetry={() => void video.refetch()}
    />
  ) : null;

  return (
    <main className="detail" data-pane={pane} aria-busy={!view.complete}>
      <DetailBar video={v} />

      <div className="detail-top">
        {stale}
        <VideoHeading video={v} />
      </div>

      <div className="detail-player">
        {playerKnown(view) && (view.complete || !wantsAudio(v)) ? (
          <Player video={v} initialMs={t} onControl={onControl} onPosition={setPosition} />
        ) : (
          // Our own audio, or the note that there is none: known once the video has answered.
          // A viewer who is on the audio wherever there is some waits for that answer too.
          <section className="player" aria-label="播放器" aria-busy="true">
            <div className="audio-card">
              <Icon name="headphones" />
              <Loading label="正在载入音频…" />
            </div>
          </section>
        )}
      </div>

      <div className="detail-switch" ref={switchBar}>
        <Segmented
          options={[
            { value: "transcript", label: "转录" },
            { value: "notes", label: notesTabLabel(news, pane) },
          ]}
          value={pane}
          onChange={(next) => {
            show(next);
            rememberPane(next);
          }}
          label="转录或笔记"
          variant="glass"
        />
      </div>

      <div className="detail-card detail-transcript">
        <Transcript
          view={view}
          visible={!narrow || pane === "transcript"}
          activeMs={position}
          scrollRequest={scrollRequest}
          onSeek={seek}
          onRetry={(onSettled) => retry.mutate(v.id, { onSettled: () => onSettled?.() })}
          retrying={retry.isPending}
        />
      </div>

      <div className="detail-card detail-notes">
        <div className="detail-notes-head">
          {stale}
          <VideoHeading video={v} />
        </div>
        <Notes video={v} onSeek={seekFromNotes} />
        {v.series ? (
          <div className="detail-steps-wide">
            <SeriesSteps videoId={v.id} series={v.series} />
          </div>
        ) : null}
      </div>

      {v.series ? (
        <div className="detail-steps-narrow">
          <SeriesSteps videoId={v.id} series={v.series} />
        </div>
      ) : null}
    </main>
  );
}
