import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { VideoDetail } from "@verbatim/contract";
import { formatTimestamp, groupParagraphs, type Paragraph } from "@verbatim/core";
import { useEffect, useMemo, useRef } from "react";
import { describeError, isSettingsProblem } from "../../api/errors";
import { transcriptQuery } from "../../api/queries";
import { ErrorNote, Loading, ProgressBar } from "../../components/common";
import { transcriptLabel } from "../../lib/format";

/** Index of the paragraph playing at `ms`: the last one that starts at or before it. */
function paragraphAt(paragraphs: readonly Paragraph[], ms: number): number {
  let lo = 0;
  let hi = paragraphs.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((paragraphs[mid]?.startMs ?? 0) <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export function Transcript({
  video,
  activeMs,
  scrollToMs,
  onSeek,
  onRetry,
  retrying,
}: {
  video: VideoDetail;
  /** Where playback (or the last jump) is; that paragraph is highlighted. */
  activeMs: number | null;
  /** Scrolled into view once, e.g. from a search hit's `?t=`. */
  scrollToMs: number | undefined;
  onSeek: (ms: number) => void;
  onRetry: () => void;
  retrying: boolean;
}) {
  const t = video.transcript;
  const revision = video.transcriptInfo?.revision ?? 0;
  const segments = useQuery({
    ...transcriptQuery(video.id, revision),
    enabled: t.state === "ready",
  });
  const paragraphs = useMemo(() => groupParagraphs(segments.data ?? []), [segments.data]);
  const active = activeMs === null ? -1 : paragraphAt(paragraphs, activeMs);
  const container = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);

  useEffect(() => {
    if (scrolled.current || scrollToMs === undefined || paragraphs.length === 0) return;
    const index = paragraphAt(paragraphs, scrollToMs);
    const node = container.current?.querySelector(`[data-index="${Math.max(0, index)}"]`);
    node?.scrollIntoView({ block: "center" });
    scrolled.current = true;
  }, [paragraphs, scrollToMs]);

  if (t.state !== "ready") {
    return (
      <section className="transcript card" aria-label="转录">
        <h2>转录</h2>
        <p>{transcriptLabel(t)}</p>
        {t.state === "transcribing" ? <ProgressBar value={t.progress} label="转录进度" /> : null}
        {t.state === "queued" || t.state === "fetching" || t.state === "transcribing" ? (
          <p className="muted small-text">完成后会自动显示，不用刷新。</p>
        ) : null}
        {t.state === "failed" ? (
          <div className="actions">
            {isSettingsProblem(t.error.code) ? (
              <Link to="/settings" hash="providers" className="button small">
                去设置
              </Link>
            ) : null}
            <button type="button" className="small" onClick={onRetry} disabled={retrying}>
              {retrying ? "重试中…" : "重新转录"}
            </button>
          </div>
        ) : null}
      </section>
    );
  }

  const info = video.transcriptInfo;
  return (
    <section className="transcript card" aria-label="转录">
      <div className="section-head">
        <h2>转录</h2>
        {info ? (
          <span className="muted small-text">
            {info.segmentCount} 句 ·{" "}
            {info.origin === "platform_subtitles" ? "平台字幕" : "语音识别"}
            {info.engine ? ` · ${info.engine}` : ""}
          </span>
        ) : null}
      </div>
      {segments.isPending ? <Loading label="正在载入转录…" /> : null}
      {segments.isError ? (
        <ErrorNote
          message={describeError(segments.error)}
          onRetry={() => void segments.refetch()}
        />
      ) : null}
      {segments.data && paragraphs.length === 0 ? (
        <p className="muted">这个视频没有识别出文字。</p>
      ) : null}
      <div ref={container} className="paragraphs">
        {paragraphs.map((p, i) => (
          <p
            key={p.firstIndex}
            data-index={i}
            className={i === active ? "paragraph active" : "paragraph"}
          >
            <button type="button" className="ts" onClick={() => onSeek(p.startMs)}>
              {formatTimestamp(p.startMs)}
            </button>
            <span>{p.text}</span>
          </p>
        ))}
      </div>
    </section>
  );
}
