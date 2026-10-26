// What the library's list holds: videos on their own, and series standing for their parts
// (`LibraryItem`). The rules for reading and changing such a list, without the cache.
import type {
  LibraryCategory,
  LibraryItem,
  LibrarySort,
  SeriesRef,
  SeriesSummary,
  VideoSummary,
} from "@verbatim/contract";
import { type OrderKey, orderKey } from "@verbatim/core";

export const videoItem = (video: VideoSummary): LibraryItem => ({ kind: "video", video });

/** One key per item, never the same for a video and a series. */
export const itemKey = (item: LibraryItem): string =>
  item.kind === "video" ? `video:${item.video.id}` : `series:${item.series.id}`;

/** The videos listed on their own (a series' parts are not among them). */
export function videosOf(items: readonly LibraryItem[]): VideoSummary[] {
  return items.flatMap((item) => (item.kind === "video" ? [item.video] : []));
}

export function seriesOf(items: readonly LibraryItem[]): SeriesSummary[] {
  return items.flatMap((item) => (item.kind === "series" ? [item.series] : []));
}

/** Whether a list in this category folds a series' parts into one item (as the server does). */
export const foldsSeries = (category: LibraryCategory | null | undefined): boolean =>
  category !== "active" && category !== "failed";

/** A video that is part of a series. */
export type Part = VideoSummary & { series: SeriesRef };
export const isPart = (video: VideoSummary): video is Part => Boolean(video.series);

/**
 * An item's place in `sort`, as the server orders them: a series by its latest part (newest),
 * its first (oldest), its whole length (longest), its latest change (recent transcript; the
 * summary does not say when its parts were transcribed).
 */
export function itemOrderKey(item: LibraryItem, sort: LibrarySort): OrderKey {
  if (item.kind === "video") return orderKey(item.video, sort);
  const s = item.series;
  const first = Date.parse(s.createdAt);
  const latest = Date.parse(s.updatedAt);
  const created = sort === "oldest" ? first : latest;
  const primary =
    sort === "longest" ? (s.durationMs ?? -1) : sort === "recent_transcript" ? latest : created;
  return { primary, created, id: s.id };
}

type Counts = SeriesSummary["parts"];

/** Which of a series' counts a part adds to, going by its transcript. */
function countsOf(video: VideoSummary): Counts {
  const t = video.transcript.state;
  return {
    inLibrary: 1,
    ready: t === "ready" ? 1 : 0,
    active: t === "queued" || t === "fetching" || t === "transcribing" ? 1 : 0,
    failed: t === "failed" ? 1 : 0,
  };
}

/** A series card with one more part in it, until the list is fetched again. */
export function withPart(series: SeriesSummary, part: VideoSummary): SeriesSummary {
  const add = countsOf(part);
  const later = Date.parse(part.createdAt) > Date.parse(series.updatedAt);
  return {
    ...series,
    parts: {
      inLibrary: series.parts.inLibrary + add.inLibrary,
      ready: series.parts.ready + add.ready,
      active: series.parts.active + add.active,
      failed: series.parts.failed + add.failed,
    },
    durationMs:
      part.durationMs === null ? series.durationMs : (series.durationMs ?? 0) + part.durationMs,
    coverUrl: series.coverUrl ?? part.coverUrl,
    updatedAt: later ? part.createdAt : series.updatedAt,
  };
}

/** The card a series new to the list gets from its first part, until the list is fetched again. */
export function seriesFromPart(part: Part): SeriesSummary {
  return {
    id: part.series.id,
    title: part.series.title,
    platform: part.platform,
    sourceUrl: null,
    partsTotal: part.series.total,
    parts: countsOf(part),
    durationMs: part.durationMs,
    coverUrl: part.coverUrl,
    createdAt: part.createdAt,
    updatedAt: part.createdAt,
  };
}
