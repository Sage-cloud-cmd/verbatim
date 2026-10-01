import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { VideoDetail } from "@verbatim/contract";
import { formatTimestamp, groupParagraphs, type Paragraph } from "@verbatim/core";
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { describeError, isSettingsProblem } from "../../api/errors";
import { transcriptQuery } from "../../api/queries";
import { ErrorNote, Loading, LongText, ProgressBar, Tag } from "../../components/common";
import { Icon } from "../../components/Icon";
import { transcriptIcon, transcriptLabel, transcriptTone } from "../../lib/format";
import { useReducedMotion } from "../../lib/useMediaQuery";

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

/** Ask the transcript to bring `ms` into view; a new `seq` asks again for the same spot. */
export type ScrollRequest = { ms: number; seq: number; smooth: boolean };

export function Transcript({
  video,
  activeMs,
  scrollRequest,
  onSeek,
  onRetry,
  retrying,
}: {
  video: VideoDetail;
  /** Where playback (or the last jump) is; that paragraph is highlighted. */
  activeMs: number | null;
  scrollRequest: ScrollRequest | null;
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
  const list = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();

  // The teal reading highlight is one layer that springs to the active paragraph.
  const [mark, setMark] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const measure = () => {
      const el = node.querySelector<HTMLElement>(`[data-index="${active}"]`);
      setMark(el ? { top: el.offsetTop, height: el.offsetHeight } : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [active]);

  const handled = useRef(-1);
  useEffect(() => {
    if (!scrollRequest || scrollRequest.seq === handled.current || paragraphs.length === 0) return;
    handled.current = scrollRequest.seq;
    const index = Math.max(0, paragraphAt(paragraphs, scrollRequest.ms));
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({
      block: "center",
      behavior: scrollRequest.smooth && !reduced ? "smooth" : "auto",
    });
  }, [scrollRequest, paragraphs, reduced]);

  const info = video.transcriptInfo;
  return (
    <section className="transcript" aria-label="转录">
      <div className="transcript-head">
        <span className="eyebrow only-wide">转录</span>
        {t.state === "ready" && info ? (
          <span className="transcript-info" title={info.engine ?? undefined}>
            {info.segmentCount} 句 ·{" "}
            {info.origin === "platform_subtitles" ? "平台字幕" : "语音识别"}
            {info.engine ? <span className="only-wide"> · {info.engine}</span> : null}
          </span>
        ) : null}
      </div>

      <div className="transcript-body">
        {t.state !== "ready" ? (
          <div className="transcript-status">
            <Tag tone={transcriptTone(t)} icon={transcriptIcon(t)}>
              {transcriptLabel(t)}
            </Tag>
            {t.state === "failed" && t.error.detail ? (
              <LongText className="job-detail" text={t.error.detail} lines={3} />
            ) : null}
            {t.state === "transcribing" ? (
              <ProgressBar value={t.progress} label="转录进度" />
            ) : null}
            {t.state === "queued" || t.state === "fetching" || t.state === "transcribing" ? (
              <p>完成后会自动显示，不用刷新。</p>
            ) : null}
            {t.state === "failed" ? (
              <div className="transcript-actions">
                {isSettingsProblem(t.error.code) ? (
                  <Link to="/settings" hash="providers" className="btn btn-gray btn-sm">
                    去设置
                  </Link>
                ) : null}
                <button
                  type="button"
                  className="btn btn-tinted btn-sm"
                  onClick={onRetry}
                  disabled={retrying}
                >
                  <Icon name="refresh" />
                  {retrying ? "重试中…" : "重新转录"}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {t.state === "ready" && segments.isPending ? <Loading label="正在载入转录…" /> : null}
        {segments.isError ? (
          <ErrorNote
            message={describeError(segments.error)}
            onRetry={() => void segments.refetch()}
          />
        ) : null}
        {segments.data && paragraphs.length === 0 ? (
          <p className="loading">这个视频没有识别出文字。</p>
        ) : null}

        <div ref={list} className="paragraphs">
          <span
            className="reading-mark"
            aria-hidden="true"
            data-shown={mark !== null}
            style={
              mark
                ? ({
                    "--mark-top": `${mark.top}px`,
                    "--mark-height": `${mark.height}px`,
                  } as CSSProperties)
                : undefined
            }
          />
          {paragraphs.map((p, i) => (
            <div key={p.firstIndex} data-index={i} className="paragraph" data-active={i === active}>
              <button
                type="button"
                className="ts"
                onClick={() => onSeek(p.startMs)}
                title={`跳到 ${formatTimestamp(p.startMs)}`}
              >
                {formatTimestamp(p.startMs)}
              </button>
              <p>{p.text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
