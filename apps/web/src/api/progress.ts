// How the page follows work that is under way: it asks again only about what is being worked on
// (never every loaded page of every list), often enough to read as movement, and refreshes the
// lists once when something finishes. The rules, without the cache, so they can be tested.
import type { SeriesDetail, SeriesSummary, VideoDetail, VideoSummary } from "@verbatim/contract";
import { isInProgress } from "../lib/format";

/** How often a list asks which of its videos are still being worked on (one request for all). */
export const LIST_POLL_MS = 1_500;
/** How often the open video is asked about while it is worked on: its progress and draft are watched. */
export const OPEN_POLL_MS = 1_000;
/** How often it is asked about while only its speakers are still to come. */
export const SPEAKERS_POLL_MS = 3_000;

/**
 * How often the open video is fetched again, or false when nothing about it is moving. Notes that
 * are merely queued count as moving: their start is a second or two away.
 */
export function openPollMs(
  video: Pick<VideoDetail, "transcript" | "notes" | "transcriptInfo"> | undefined,
): number | false {
  if (!video) return false;
  if (isInProgress(video)) return OPEN_POLL_MS;
  return video.transcriptInfo?.speakersPending ? SPEAKERS_POLL_MS : false;
}

/**
 * Of the videos the page shows as being worked on, those the server no longer counts among them:
 * they have finished or failed, and the lists and counts have changed with them.
 */
export function settledIds(
  shown: readonly Pick<VideoSummary, "id" | "transcript" | "notes">[],
  active: readonly Pick<VideoSummary, "id">[],
): string[] {
  const still = new Set(active.map((v) => v.id));
  return [...new Set(shown.filter((v) => isInProgress(v) && !still.has(v.id)).map((v) => v.id))];
}

/**
 * Whether what the server says is under way has moved past a series card the page shows: a part
 * that was under way no longer is, or one that was not now is (new parts queued, from here or
 * elsewhere), or the card counts parts under way and none is. `before`: the last answer, unknown
 * on the first. `complete`: the answer lists everything under way (not cut at its limit); only
 * then does "none of its parts" mean none.
 */
export function seriesMoved(
  shown: readonly Pick<SeriesSummary, "id" | "parts">[],
  before: readonly Pick<VideoSummary, "id" | "series">[] | undefined,
  now: readonly Pick<VideoSummary, "id" | "series">[],
  complete: boolean,
): boolean {
  const ids = new Set(shown.map((s) => s.id));
  const ofShown = (v: Pick<VideoSummary, "series">) => Boolean(v.series && ids.has(v.series.id));
  if (before) {
    const was = new Set(before.filter(ofShown).map((v) => v.id));
    const is = new Set(now.filter(ofShown).map((v) => v.id));
    if ([...was].some((id) => !is.has(id)) || [...is].some((id) => !was.has(id))) return true;
  }
  if (!complete) return false;
  const busy = new Set(now.flatMap((v) => (v.series ? [v.series.id] : [])));
  return shown.some((s) => s.parts.active > 0 && !busy.has(s.id));
}

/**
 * How often a series' page is asked again: as often as a list, while a part is worked on or the
 * overview is on its way; not at all otherwise.
 */
export function seriesPollMs(series: Pick<SeriesDetail, "parts" | "overview"> | undefined) {
  if (!series) return false;
  const writing = series.overview.state === "waiting" || series.overview.state === "writing";
  return writing || series.parts.some((part) => isInProgress(part.video)) ? LIST_POLL_MS : false;
}

/**
 * A newer reading of a video, with no less progress than the page already shows for the same
 * step: an answer that was overtaken on the way must not move a bar backwards.
 */
export function keepProgress<V extends Pick<VideoSummary, "transcript" | "notes">>(
  before: Pick<VideoSummary, "transcript" | "notes"> | undefined,
  after: V,
): V {
  let { transcript, notes } = after;
  if (before?.transcript.state === "transcribing" && transcript.state === "transcribing")
    transcript = {
      ...transcript,
      progress: Math.max(before.transcript.progress, transcript.progress),
    };
  // The audio arriving: a share once known stays at least that (a later answer may not know it).
  const fetched = before?.transcript.state === "fetching" ? before.transcript.progress : null;
  if (typeof fetched === "number" && transcript.state === "fetching")
    transcript = { ...transcript, progress: Math.max(fetched, transcript.progress ?? 0) };
  if (before?.notes.state === "generating" && notes.state === "generating")
    notes = { ...notes, progress: Math.max(before.notes.progress, notes.progress) };
  return { ...after, transcript, notes };
}

/** Only what a list holds of a video (a full record carries more). */
export function summaryOf(video: VideoSummary): VideoSummary {
  return {
    id: video.id,
    title: video.title,
    platform: video.platform,
    sourceUrl: video.sourceUrl,
    durationMs: video.durationMs,
    createdAt: video.createdAt,
    ...(video.transcribedAt === undefined ? {} : { transcribedAt: video.transcribedAt }),
    ...(video.transcriptRevision === undefined
      ? {}
      : { transcriptRevision: video.transcriptRevision }),
    transcript: video.transcript,
    notes: video.notes,
    coverUrl: video.coverUrl,
    ...(video.series === undefined ? {} : { series: video.series }),
  };
}
