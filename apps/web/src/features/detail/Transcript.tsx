import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TranscriptState } from "@verbatim/contract";
import {
  formatTimestamp,
  groupParagraphs,
  noAudioReason,
  paragraphAt,
  speakerLabel,
} from "@verbatim/core";
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { describeError, describeJobError, isSettingsProblem } from "../../api/errors";
import {
  knownTranscriptRevision,
  textSoFarQuery,
  transcriptQuery,
  transcriptReadable,
} from "../../api/queries";
import { ErrorNote, Loading, LongText, ProgressBar, Tag } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { isInProgress, transcriptIcon, transcriptLabel, transcriptTone } from "../../lib/format";
import { useReducedMotion } from "../../lib/useMediaQuery";
import { useWorkerDown } from "../../lib/useWorkerDown";
import { type ReadingPlace, readPlace, restorePlace } from "./readingPlace";
import { foldTextSoFar, soFarLine, type VideoView, whichText } from "./view";

/** Ask the transcript to bring `ms` into view; a new `seq` asks again for the same spot. */
export type ScrollRequest = { ms: number; seq: number; smooth: boolean };

/** How many stretches without text are named one by one; past that, 「等」. */
const SHOWN_GAPS = 6;

export function Transcript({
  view,
  visible,
  activeMs,
  scrollRequest,
  onSeek,
  onRetry,
  retrying,
}: {
  /** The video, or the list's summary of it while the video itself is still being fetched. */
  view: VideoView;
  /** False while the notes are shown in its place (narrow screens). */
  visible: boolean;
  /** Where playback (or the last jump) is; that paragraph is highlighted. */
  activeMs: number | null;
  scrollRequest: ScrollRequest | null;
  onSeek: (ms: number) => void;
  /** Transcribe again; `onSettled` runs once the server has answered either way. */
  onRetry: (onSettled?: () => void) => void;
  retrying: boolean;
}) {
  const { video, complete } = view;
  const t = video.transcript;
  const info = video.transcriptInfo;
  const detail = complete ? video : undefined;
  const summary = complete ? undefined : video;
  // While a finished transcript is transcribed again (or that run failed), the previous text stays
  // readable under the status until the new revision replaces it.
  const readable = transcriptReadable(detail, summary);
  const segments = useQuery({ ...transcriptQuery(video.id), enabled: readable });
  const [confirmRetry, setConfirmRetry] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  // Asked only while this video waits or is worked on: is anything working the queue off?
  const workerDown = useWorkerDown(isInProgress(video));

  // A newer revision than the one read (speakers told apart, transcribed again): read it, once.
  const wanted = knownTranscriptRevision(detail, summary) ?? null;
  const latest = segments.data;
  const asked = useRef<number | null>(null);
  const { refetch, isFetching } = segments;
  useEffect(() => {
    if (wanted === null || !latest || (latest.revision ?? 0) >= wanted) return;
    if (isFetching || asked.current === wanted) return;
    asked.current = wanted;
    void refetch();
  }, [wanted, latest, isFetching, refetch]);

  // While a video is transcribed for the first time, what has been recognised so far can be read:
  // the first minutes are there long before the last. Every stretch of transcribing has a text of
  // its own, so one that follows a failure or a retry starts from nothing, whatever was held.
  const mayHaveText = t.state === "transcribing" || t.state === "ready";
  const [stretch, setStretch] = useState({ live: mayHaveText, n: 0 });
  if (stretch.live !== mayHaveText) {
    setStretch({ live: mayHaveText, n: stretch.n + (mayHaveText ? 1 : 0) });
  }
  const soFar = useQuery({
    ...textSoFarQuery(video.id, stretch.n, foldTextSoFar),
    enabled: t.state === "transcribing" && !readable,
  });
  const text = whichText(latest, soFar.data, t.state) === "soFar" ? soFar.data : latest;

  // The text on screen stays until its replacement has arrived, and the reader's place is kept
  // across the swap: the paragraph at the top of the view is found again by its time. That goes
  // for the transcript taking the place of the text so far as for one transcript replacing another.
  const [shown, setShown] = useState(text);
  const paragraphs = useMemo(() => groupParagraphs(shown?.segments ?? []), [shown]);
  /** The text so far, when that is what is on screen. */
  const partial = shown !== undefined && "next" in shown ? shown : null;
  const readingSoFar = partial !== null;
  // The transcript is stored and on its way. Until it is on screen, nothing above the text so far
  // changes in this pane: what appears or goes there comes in the same step as the swap.
  const awaited = readingSoFar && t.state === "ready";
  const status: TranscriptState = awaited ? { state: "transcribing", progress: 100 } : t;

  // Outside this pane one thing does change in that moment: the player gets its audio and is no
  // longer the height it was, which on a narrow screen (where the page itself scrolls) moves the
  // text under the reader. So while the text so far is read, where the reader is gets noted as
  // they scroll, and is put back in that step, for browsers that do not hold the place themselves
  // (Safari).
  const reading = useRef<ReadingPlace | null>(null);
  useEffect(() => {
    if (!readingSoFar) {
      reading.current = null;
      return;
    }
    const note = () => {
      reading.current = readPlace(list.current);
    };
    note();
    // Captured at the window: the pane's own scroll box (wide screens) is heard there too.
    window.addEventListener("scroll", note, { passive: true, capture: true });
    return () => window.removeEventListener("scroll", note, { capture: true });
  }, [readingSoFar]);
  useLayoutEffect(() => {
    const place = reading.current;
    if (awaited && place) restorePlace(list.current, place.index, place.offset);
  }, [awaited]);

  const keep = useRef<{ ms: number; offset: number } | null>(null);
  useLayoutEffect(() => {
    if (text === shown) return;
    // More sentences at the end of the same text so far move nothing that is on screen.
    const grows =
      partial !== null &&
      text !== undefined &&
      "next" in text &&
      text.segments[0] === partial.segments[0];
    // Where the reader is: as noted while they read the text so far (this very step may have
    // moved the page under them already), else as it is now.
    const now = () => (partial !== null ? reading.current : readPlace(list.current));
    const place = !grows && shown && text && paragraphs.length > 0 ? now() : null;
    const from = place ? paragraphs[place.index] : undefined;
    keep.current = place && from ? { ms: from.startMs, offset: place.offset } : null;
    setShown(text);
  }, [text, shown, partial, paragraphs]);
  useLayoutEffect(() => {
    const place = keep.current;
    keep.current = null;
    if (place)
      restorePlace(list.current, Math.max(0, paragraphAt(paragraphs, place.ms)), place.offset);
  }, [paragraphs]);

  const active = activeMs === null ? -1 : paragraphAt(paragraphs, activeMs);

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

  // Stretches with sound and no text (the transcript says which): each one is a place to listen.
  const gaps = (t.state === "ready" ? info?.gaps : undefined) ?? [];
  /** To a moment the transcript has no words for: the player there, the text around it in view. */
  const jumpTo = (ms: number) => {
    onSeek(ms);
    const index = Math.max(0, paragraphAt(paragraphs, ms));
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({
      block: "center",
      behavior: reduced ? "auto" : "smooth",
    });
  };

  // A request waits until there is something to scroll to and it can be seen: while the notes
  // are in front (narrow screens), scrolling a hidden transcript would do nothing.
  const handled = useRef(-1);
  useEffect(() => {
    if (!scrollRequest || scrollRequest.seq === handled.current) return;
    if (!visible || paragraphs.length === 0) return;
    handled.current = scrollRequest.seq;
    const index = Math.max(0, paragraphAt(paragraphs, scrollRequest.ms));
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({
      block: "center",
      behavior: scrollRequest.smooth && !reduced ? "smooth" : "auto",
    });
  }, [scrollRequest, paragraphs, reduced, visible]);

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
        {t.state === "ready" && video.transcribeAgain ? (
          <button
            type="button"
            className="tool-btn transcript-redo"
            aria-label="重新转录"
            title="重新转录"
            onClick={() => setConfirmRetry(true)}
            disabled={retrying}
          >
            <Icon name="refresh" />
          </button>
        ) : null}
      </div>
      {info?.speakersPending && !awaited ? (
        <p className="transcript-note" role="status">
          正在区分说话人，完成后会自动标上
        </p>
      ) : null}
      {t.state === "ready" && info?.backupBecause ? (
        <p className="transcript-note transcript-backup" title={info.backupBecause}>
          {/* Both recognizers named (" + "): the backup was tried on the stretches the primary
              left, and may have heard nothing there; the reason says which. Said the same way
              by the extension and DeepTutor. */}
          {info.engine?.includes(" + ")
            ? "有几段先用的那家没转成，由兜底那家补上："
            : "这次全部是兜底那家转的（先用的那家没转成）："}
          {info.backupBecause}
        </p>
      ) : null}
      {t.state === "ready" && info?.speakersMissing ? (
        <p className="transcript-note transcript-backup" title={info.speakersMissing}>
          这次没有区分说话人：{info.speakersMissing}
        </p>
      ) : null}
      {t.state === "ready" && gaps.length > 0 ? (
        <p className="transcript-note transcript-backup transcript-gaps">
          {gaps.length === 1 ? "这一段" : `这 ${gaps.length} 段`}有声音，但没识别出文字：
          {gaps.slice(0, SHOWN_GAPS).map((gap) => (
            <button
              key={gap.startMs}
              type="button"
              className="ts-chip"
              title={`跳到 ${formatTimestamp(gap.startMs)}`}
              onClick={() => jumpTo(gap.startMs)}
            >
              {formatTimestamp(gap.startMs)}–{formatTimestamp(gap.endMs)}
            </button>
          ))}
          {gaps.length > SHOWN_GAPS ? <span> 等</span> : null}
        </p>
      ) : null}

      <div className="transcript-body">
        {status.state === "ready" && t.state === "ready" && t.retryFailed ? (
          // Transcribed again, and that attempt failed: the text below is the one from before,
          // whole and readable. Said once, at the top, with what can be done about it.
          <div className="transcript-status">
            <div className="note note-warn" role="status">
              <Icon name="error" />
              <span className="note-text">
                重新转录没成功：{describeJobError(t.retryFailed.code)}
                。下面是上一次的原文，照常可看。
                {t.retryFailed.detail ? (
                  <LongText className="job-detail" text={t.retryFailed.detail} lines={2} />
                ) : null}
              </span>
            </div>
            {complete && (isSettingsProblem(t.retryFailed.code) || video.transcribeAgain) ? (
              <div className="transcript-actions">
                {isSettingsProblem(t.retryFailed.code) ? (
                  <Link to="/settings" hash="providers" className="btn btn-gray btn-sm">
                    去设置
                  </Link>
                ) : null}
                {video.transcribeAgain ? (
                  <button
                    type="button"
                    className="btn btn-tinted btn-sm"
                    onClick={() => onRetry()}
                    disabled={retrying}
                  >
                    <Icon name="refresh" />
                    {retrying ? "重试中…" : "再试一次"}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {status.state !== "ready" ? (
          <div className="transcript-status">
            <Tag tone={transcriptTone(status)} icon={transcriptIcon(status)}>
              {transcriptLabel(status, workerDown)}
            </Tag>
            {t.state === "failed" && t.error.detail ? (
              <LongText className="job-detail" text={t.error.detail} lines={3} />
            ) : null}
            {status.state === "transcribing" ? (
              <ProgressBar value={status.progress} label="转录进度" />
            ) : null}
            {status.state === "fetching" && typeof status.progress === "number" ? (
              <ProgressBar value={status.progress} label="获取音频进度" />
            ) : null}
            {status.state === "queued" ||
            status.state === "fetching" ||
            status.state === "transcribing" ? (
              <p>
                {partial !== null
                  ? "已经识别出来的部分可以先读，后面的会接着出来。"
                  : paragraphs.length > 0
                    ? "完成后会替换下面的旧转录，不用刷新。"
                    : "完成后会自动显示，不用刷新。"}
              </p>
            ) : null}
            {/* Whether it can be transcribed again is only known once the video itself is in. */}
            {t.state === "failed" && complete && !video.transcribeAgain ? (
              <p>{noAudioReason(video.platform)}</p>
            ) : null}
            {t.state === "failed" && video.transcribeAgain ? (
              <div className="transcript-actions">
                {isSettingsProblem(t.error.code) ? (
                  <Link to="/settings" hash="providers" className="btn btn-gray btn-sm">
                    去设置
                  </Link>
                ) : null}
                <button
                  type="button"
                  className="btn btn-tinted btn-sm"
                  onClick={() => onRetry()}
                  disabled={retrying}
                >
                  <Icon name="refresh" />
                  {retrying ? "重试中…" : "重新转录"}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {readable && segments.isPending && partial === null ? (
          <Loading label="正在载入转录…" />
        ) : null}
        {segments.isError ? (
          <ErrorNote
            message={describeError(segments.error)}
            onRetry={() => void segments.refetch()}
          />
        ) : null}
        {/* Only the video itself can say that its transcript holds no words. */}
        {shown && paragraphs.length === 0 && complete && info ? (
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
              <p>
                {p.speaker === undefined ? null : (
                  <span className="speaker" data-speaker={p.speaker % 2}>
                    {speakerLabel(p.speaker)}
                  </span>
                )}
                {p.text}
              </p>
            </div>
          ))}
        </div>
        {partial !== null ? (
          <p className="loading" role="status">
            {soFarLine(partial, t.state === "ready")}
          </p>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmRetry}
        title="重新转录？"
        body="会从原视频重新识别一遍，替换现在的转录；用百炼识别时，还会分出不同的说话人。AI 笔记会随之重写，你手动改过的笔记会保留。"
        confirmLabel="重新转录"
        icon="refresh"
        busy={retrying}
        onConfirm={() => onRetry(() => setConfirmRetry(false))}
        onClose={() => setConfirmRetry(false)}
      />
    </section>
  );
}
