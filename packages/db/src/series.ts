import type { SeriesOverview } from "@verbatim/contract";
import { eq, inArray } from "drizzle-orm";
import type { Conn } from "./open";
import { series, videos } from "./schema";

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
