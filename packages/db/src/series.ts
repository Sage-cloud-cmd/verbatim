import type { SeriesOverview } from "@verbatim/contract";
import { seriesShortName } from "@verbatim/core";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { newId } from "./ids";
import type { Conn } from "./open";
import { notes, series, videos } from "./schema";

export type SeriesRow = typeof series.$inferSelect;

/**
 * A part's notes changed (written, rewritten, edited, or the part left the series): the series'
 * overview is to be written again. The worker waits until the series is quiet before it does.
 * Nothing happens for a video that is not part of a series.
 */
export function markSeriesOverviewWanted(conn: Conn, videoIds: string[], at = Date.now()): void {
  if (videoIds.length === 0) return;
  const owners = conn
    .select({ seriesId: videos.seriesId })
    .from(videos)
    .where(inArray(videos.id, videoIds))
    .all()
    .map((row) => row.seriesId)
    .filter((id): id is string => id !== null);
  for (const id of new Set(owners)) {
    conn
      .update(series)
      .set({ overviewWantedAt: new Date(at) })
      .where(eq(series.id, id))
      .run();
  }
}

/** `overviewSources` as written: `{ videoId: notesRevision }`; anything unreadable is empty. */
export function overviewSourcesOf(row: Pick<SeriesRow, "overviewSources">): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(row.overviewSources ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] =>
        Number.isSafeInteger(entry[1]),
      ),
    );
  } catch {
    return {};
  }
}

/**
 * The overview as the contract shows it (`SeriesOverview`), from the series row and the notes its
 * parts have now (`notes`: video id → notes revision, parts without notes left out).
 * `describeError` turns a stored failure into words for people.
 */
export function seriesOverviewOf(
  row: SeriesRow,
  notes: Record<string, number>,
  llmConfigured: boolean,
  describeError: (code: string, detail: string | null) => string,
): SeriesOverview {
  const sources = overviewSourcesOf(row);
  const stale =
    row.overviewMarkdown !== null &&
    (Object.keys(sources).length !== Object.keys(notes).length ||
      Object.entries(notes).some(([id, revision]) => sources[id] !== revision));
  const base = {
    markdown: row.overviewMarkdown,
    stale,
    updatedAt: row.overviewAt ? row.overviewAt.toISOString() : null,
    model: row.overviewModel,
  };
  if (row.overviewState === "running") return { ...base, state: "writing", error: null };
  if (Object.keys(notes).length === 0) {
    return { ...base, state: row.overviewMarkdown ? "ready" : "none", error: null };
  }
  if (!llmConfigured) {
    return {
      ...base,
      state: row.overviewMarkdown ? "ready" : "none",
      error: "没有配置笔记模型，写不了整套概览",
    };
  }
  if (row.overviewState === "failed") {
    const error = describeError(row.overviewErrorCode ?? "internal", row.overviewErrorDetail);
    return { ...base, state: "failed", error };
  }
  if (row.overviewMarkdown === null || stale) return { ...base, state: "waiting", error: null };
  return { ...base, state: "ready", error: null };
}

// ---------------------------------------------------------------- belonging to a series

/** Where a video stands in a series, as `VideoSummary.series` shows it. */
export type SeriesPlace = { id: string; title: string; index: number; total: number | null };

/**
 * The series of each of the person's videos that is part of one, by video id. Videos of another
 * person, and videos on their own, are not in the map.
 */
export function seriesPlaces(
  conn: Conn,
  userId: string,
  videoIds: readonly string[],
): Map<string, SeriesPlace> {
  const places = new Map<string, SeriesPlace>();
  if (videoIds.length === 0) return places;
  const rows = conn
    .select({
      videoId: videos.id,
      index: videos.seriesIndex,
      id: series.id,
      title: series.title,
      total: series.partsTotal,
    })
    .from(videos)
    .innerJoin(series, eq(series.id, videos.seriesId))
    .where(and(eq(videos.userId, userId), inArray(videos.id, [...videoIds])))
    .all();
  for (const row of rows) {
    if (row.index === null || row.index < 1) continue;
    places.set(row.videoId, { id: row.id, title: row.title, index: row.index, total: row.total });
  }
  return places;
}

/** Every lookup is scoped by owner: another person's series finds nothing, like a missing one. */
export function findSeries(conn: Conn, userId: string, id: string): SeriesRow | undefined {
  return conn
    .select()
    .from(series)
    .where(and(eq(series.userId, userId), eq(series.id, id)))
    .get();
}

export function findSeriesByKey(
  conn: Conn,
  userId: string,
  sourceKey: string,
): SeriesRow | undefined {
  return conn
    .select()
    .from(series)
    .where(and(eq(series.userId, userId), eq(series.sourceKey, sourceKey)))
    .get();
}

export function listSeriesRows(conn: Conn, userId: string): SeriesRow[] {
  return conn.select().from(series).where(eq(series.userId, userId)).all();
}

/** The person's videos in a series, in order: by place, then as they were added. */
export function seriesVideoRows(conn: Conn, userId: string, seriesId: string) {
  return conn
    .select()
    .from(videos)
    .where(and(eq(videos.userId, userId), eq(videos.seriesId, seriesId)))
    .orderBy(asc(videos.seriesIndex), asc(videos.createdAt), asc(videos.id))
    .all();
}

/** The notes of each of these videos that has notes. */
export function notesOf(
  conn: Conn,
  videoIds: readonly string[],
): Map<string, typeof notes.$inferSelect> {
  if (videoIds.length === 0) return new Map();
  return new Map(
    conn
      .select()
      .from(notes)
      .where(inArray(notes.videoId, [...videoIds]))
      .all()
      .map((row) => [row.videoId, row]),
  );
}

/** The notes revision of each of these videos that has notes. */
export function notesRevisions(conn: Conn, videoIds: readonly string[]): Record<string, number> {
  if (videoIds.length === 0) return {};
  return Object.fromEntries(
    conn
      .select({ videoId: notes.videoId, revision: notes.revision })
      .from(notes)
      .where(inArray(notes.videoId, [...videoIds]))
      .all()
      .map((row) => [row.videoId, row.revision]),
  );
}

/** Keys of series grouped from titles for videos added before series existed (`legacy:<platform>:<tag>`). */
export const LEGACY_SERIES_PREFIX = "legacy:";

/**
 * The source's title for a series and the name it goes by: `sourceTitle` as the source gives it,
 * `title` its short name (`seriesShortName`), except on a series the person renamed
 * (`titleEdited`), whose name stays. For `update … set` and `on conflict do update set`.
 */
function sourceTitled(sourceTitle: string): { sourceTitle: string; title: SQL } {
  const short = seriesShortName(sourceTitle);
  return {
    sourceTitle,
    title: sql`case when ${series.titleEdited} then ${series.title} else ${short} end`,
  };
}

export type SeriesPlacement = {
  userId: string;
  platform: SeriesRow["platform"];
  /** The series' `sourceKey`. */
  key: string;
  /** The source's title for the series; it goes by `seriesShortName` of it. */
  title: string;
  /**
   * True when `title` is only a guess (worked out from a part's title): it names a series that
   * is new, and never replaces the title a series already has.
   */
  titleIsGuess?: boolean;
  /** Left as it is when undefined. */
  total?: number | null | undefined;
  url?: string | null | undefined;
  videoId: string;
  index: number;
  at: number;
};

/**
 * Puts one of the person's videos in the series `key` names, at `index`: found or made (one per
 * owner and key), its title, size and page brought up to date from what the source says now.
 *
 * A video that sits in a series grouped from titles (`legacy:`) while no series has this key yet
 * takes that series along: the series is renamed to the key rather than a second one made, so
 * a course handed over again after the grouping keeps its lessons together. A series the video
 * leaves is deleted when nothing is left in it, and otherwise has its overview written again.
 * Returns the series' id; nothing happens for another person's video.
 */
export function placeInSeries(conn: Conn, placement: SeriesPlacement): string | null {
  const { userId, key, videoId, index } = placement;
  const video = conn
    .select({ seriesId: videos.seriesId, seriesIndex: videos.seriesIndex })
    .from(videos)
    .where(and(eq(videos.userId, userId), eq(videos.id, videoId)))
    .get();
  if (!video) return null;
  const at = new Date(placement.at);
  const fields = {
    platform: placement.platform,
    ...(placement.titleIsGuess ? {} : sourceTitled(placement.title)),
    ...(placement.total !== undefined ? { partsTotal: placement.total } : {}),
    ...(placement.url !== undefined ? { sourceUrl: placement.url } : {}),
    updatedAt: at,
  };
  let target = findSeriesByKey(conn, userId, key);
  if (!target && video.seriesId) {
    const current = conn.select().from(series).where(eq(series.id, video.seriesId)).get();
    if (
      current?.sourceKey.startsWith(LEGACY_SERIES_PREFIX) &&
      !key.startsWith(LEGACY_SERIES_PREFIX)
    ) {
      conn
        .update(series)
        .set({ ...fields, sourceKey: key, ...sourceTitled(placement.title) })
        .where(eq(series.id, current.id))
        .run();
      target = { ...current, sourceKey: key };
    }
  }
  let id: string;
  if (target) {
    id = target.id;
    conn.update(series).set(fields).where(eq(series.id, id)).run();
  } else {
    id = conn
      .insert(series)
      .values({
        id: newId(),
        userId,
        platform: placement.platform,
        sourceKey: key,
        sourceUrl: placement.url ?? null,
        title: seriesShortName(placement.title),
        sourceTitle: placement.title,
        partsTotal: placement.total ?? null,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoUpdate({ target: [series.userId, series.sourceKey], set: fields })
      .returning({ id: series.id })
      .get().id;
  }
  if (video.seriesId === id && video.seriesIndex === index) return id;
  conn.update(videos).set({ seriesId: id, seriesIndex: index }).where(eq(videos.id, videoId)).run();
  const hasNotes = notesRevisions(conn, [videoId])[videoId] !== undefined;
  // Its notes now count towards this series' overview, and no longer towards the one it left.
  if (hasNotes) markSeriesOverviewWanted(conn, [videoId], placement.at);
  if (video.seriesId !== null && video.seriesId !== id) {
    leftSeries(conn, video.seriesId, hasNotes, placement.at);
  }
  return id;
}

/**
 * A part left a series (moved, or deleted): the series goes when it has no part left; otherwise
 * its overview is written again when the part that left had notes it was written from.
 */
export function leftSeries(conn: Conn, seriesId: string, hadNotes: boolean, at = Date.now()): void {
  const left = conn
    .select({ id: videos.id })
    .from(videos)
    .where(eq(videos.seriesId, seriesId))
    .limit(1)
    .get();
  if (!left) {
    conn.delete(series).where(eq(series.id, seriesId)).run();
    return;
  }
  if (hadNotes) {
    conn
      .update(series)
      .set({ overviewWantedAt: new Date(at) })
      .where(eq(series.id, seriesId))
      .run();
  }
}

/**
 * Before `overviewWantedAt` this, a wish to write the overview is for right away: the worker
 * then neither waits for the series to be quiet for a while nor for its parts' jobs to finish.
 */
export const OVERVIEW_NOW_BEFORE = new Date(24 * 60 * 60 * 1000);

/**
 * The person asked for the series' overview to be written again now (`regenerateSeriesOverview`):
 * `overviewWantedAt` becomes the epoch (`new Date(0)`, before `OVERVIEW_NOW_BEFORE`), which the
 * worker takes as "now, without waiting"; a failure recorded earlier is cleared (`overviewState`
 * back to `idle`, its error gone), so the series shows as waiting until the worker takes it. A
 * series being written right now (`running`) is left to its writer: only the wish is recorded.
 * `at` is when it was asked, kept as the series' `updatedAt`.
 */
export function requestSeriesOverviewNow(conn: Conn, seriesId: string, at = Date.now()): void {
  conn
    .update(series)
    .set({ overviewWantedAt: new Date(0), updatedAt: new Date(at) })
    .where(eq(series.id, seriesId))
    .run();
  conn
    .update(series)
    .set({ overviewState: "idle", overviewErrorCode: null, overviewErrorDetail: null })
    .where(and(eq(series.id, seriesId), eq(series.overviewState, "failed")))
    .run();
}

/** Whether the overview is wished for right away (`requestSeriesOverviewNow`). */
export function overviewWantedNow(row: Pick<SeriesRow, "overviewWantedAt">): boolean {
  return (
    row.overviewWantedAt !== null && row.overviewWantedAt.getTime() < OVERVIEW_NOW_BEFORE.getTime()
  );
}

/** Everyone's videos of these platforms that are in no series yet, oldest first. */
export function videosOutsideSeries(conn: Conn, platforms: readonly SeriesRow["platform"][]) {
  return conn
    .select()
    .from(videos)
    .where(and(isNull(videos.seriesId), inArray(videos.platform, [...platforms])))
    .orderBy(asc(videos.createdAt), asc(videos.id))
    .all();
}

/** Everyone's Bilibili series whose size is not known yet (grouped from titles, not asked). */
export function bilibiliSeriesToAsk(conn: Conn): SeriesRow[] {
  return conn
    .select()
    .from(series)
    .where(and(eq(series.platform, "bilibili"), isNull(series.partsTotal)))
    .orderBy(asc(series.createdAt))
    .all();
}

/** What the source says about a series now; its name follows the title unless renamed. */
export function updateSeriesSource(
  conn: Conn,
  id: string,
  set: Pick<SeriesRow, "partsTotal" | "sourceUrl"> & { sourceTitle: string },
  at = Date.now(),
): void {
  const { sourceTitle, ...rest } = set;
  conn
    .update(series)
    .set({ ...rest, ...sourceTitled(sourceTitle), updatedAt: new Date(at) })
    .where(eq(series.id, id))
    .run();
}

/** The highest place taken in a series; 0 when it is empty. */
export function lastSeriesIndex(conn: Conn, seriesId: string): number {
  return conn
    .select({ index: videos.seriesIndex })
    .from(videos)
    .where(eq(videos.seriesId, seriesId))
    .all()
    .reduce((top, row) => Math.max(top, row.index ?? 0), 0);
}

/**
 * Series from before short names (no `sourceTitle`): the title they have is the source's, and
 * they go by its short name from now on. Run when the API starts; a second run changes nothing.
 */
export function shortenSeriesTitles(conn: Conn): void {
  const rows = conn
    .select({ id: series.id, title: series.title })
    .from(series)
    .where(and(isNull(series.sourceTitle), eq(series.titleEdited, false)))
    .all();
  for (const row of rows) {
    conn
      .update(series)
      .set({ sourceTitle: row.title, title: seriesShortName(row.title) })
      .where(eq(series.id, row.id))
      .run();
  }
}

/**
 * The person names their series (`title`, already trimmed), or with an empty name has it go by
 * the source's title again. Null when the person has no series with this id.
 */
export function renameSeries(
  conn: Conn,
  userId: string,
  id: string,
  title: string,
  at = Date.now(),
): SeriesRow | null {
  const row = findSeries(conn, userId, id);
  if (!row) return null;
  const set =
    title === ""
      ? { title: seriesShortName(row.sourceTitle ?? row.title), titleEdited: false }
      : { title, titleEdited: true };
  return (
    conn
      .update(series)
      .set({ ...set, updatedAt: new Date(at) })
      .where(and(eq(series.userId, userId), eq(series.id, id)))
      .returning()
      .get() ?? null
  );
}
