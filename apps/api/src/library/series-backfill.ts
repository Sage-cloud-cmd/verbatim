import { type Platforms, partTitle, splitHashtags } from "@verbatim/core";
import {
  bilibiliSeriesToAsk,
  type Db,
  findSeriesByKey,
  LEGACY_SERIES_PREFIX,
  lastSeriesIndex,
  placeInSeries,
  seriesVideoRows,
  shortenSeriesTitles,
  updateSeriesSource,
  type VideoRow,
  videosOutsideSeries,
} from "@verbatim/db";

// Videos added before series existed are put in series once, when the API starts. Only videos in
// no series are touched, so running it again changes nothing, and a series made since (a course
// handed over again, a part fetched) is joined rather than made a second time.

const BILIBILI_PART = /^bilibili:([0-9a-z]+):p([1-9][0-9]*)$/;

/**
 * What a Bilibili series is called until Bilibili is asked: the parts' shared tag (`第一节 #课名`),
 * or the video title before ` · 分 P 名`, or the part's title itself.
 */
function guessedTitle(partTitleText: string): string {
  const { text, tags } = splitHashtags(partTitleText);
  const tag = tags.at(-1);
  if (tag) return tag.slice(1);
  const cut = text.lastIndexOf(" · ");
  return cut > 0 ? text.slice(0, cut) : text;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== null) groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

/**
 * Puts videos from before series into series, everyone's at once:
 * - Bilibili parts (`bilibili:<id>:p<N>`) of one video, two or more of them, or one that is not
 *   the first part, or one whose video already has a series: the series `bilibili:<id>`, at
 *   their part, titled by a guess until Bilibili is asked (`refreshBilibiliSeries`).
 * - 小鹅通 and 学丞 lessons of one platform whose titles end in the same hashtag, two or more of
 *   them (or joining such a series already made): `legacy:<platform>:<tag>`, titled by the tag,
 *   in the order they were added. A course handed over again later renames it (`placeInSeries`).
 * Series from before short names go by their short name first (`shortenSeriesTitles`).
 */
export function groupLegacySeries(db: Db, at = Date.now()): void {
  db.transaction(
    (tx) => {
      shortenSeriesTitles(tx);
      const outside = videosOutsideSeries(tx, ["bilibili", "xiaoe", "xuecheng"]);
      const parts = groupBy(
        outside.filter((video) => video.platform === "bilibili"),
        (video) => {
          const id = BILIBILI_PART.exec(video.sourceKey ?? "")?.[1];
          return id ? `${video.userId}\n${id}` : null;
        },
      );
      for (const [group, videos] of parts) {
        const [userId = "", id = ""] = group.split("\n");
        const key = `bilibili:${id}`;
        const p = (video: VideoRow) => Number(BILIBILI_PART.exec(video.sourceKey ?? "")?.[2]);
        const several =
          videos.length > 1 ||
          videos.some((video) => p(video) > 1) ||
          findSeriesByKey(tx, userId, key) !== undefined;
        if (!several) continue;
        const first = videos[0];
        const url = first?.sourceUrl ? firstPartUrl(first.sourceUrl) : undefined;
        for (const video of videos) {
          placeInSeries(tx, {
            userId,
            platform: "bilibili",
            key,
            title: guessedTitle(first?.title ?? video.title),
            titleIsGuess: true,
            url,
            videoId: video.id,
            index: p(video),
            at,
          });
        }
      }
      const lessons = groupBy(
        outside.filter((video) => video.platform !== "bilibili"),
        (video) => {
          const tag = splitHashtags(video.title).tags.at(-1);
          return tag
            ? `${video.userId}\n${LEGACY_SERIES_PREFIX}${video.platform}:${tag.slice(1)}`
            : null;
        },
      );
      for (const [group, videos] of lessons) {
        const [userId = "", key = ""] = group.split("\n");
        const existing = findSeriesByKey(tx, userId, key);
        if (videos.length < 2 && !existing) continue;
        let index = existing ? lastSeriesIndex(tx, existing.id) : 0;
        for (const video of videos) {
          placeInSeries(tx, {
            userId,
            platform: video.platform,
            key,
            title: key.slice(key.lastIndexOf(":") + 1),
            titleIsGuess: true,
            videoId: video.id,
            index: ++index,
            at,
          });
        }
      }
    },
    { behavior: "immediate" },
  );
}

/** A part's page without its `?p=`: the video's first part. */
function firstPartUrl(sourceUrl: string): string | undefined {
  try {
    const url = new URL(sourceUrl);
    url.search = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

const ASK_TIMEOUT_MS = 30_000;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

/**
 * Asks Bilibili, one video a second at most, for the real title and size of each Bilibili series
 * whose size is not known (those grouped from titles). One that does not answer keeps its guess
 * and is asked again the next time the API starts.
 */
export async function refreshBilibiliSeries(
  db: Db,
  platforms: Pick<Platforms, "bilibiliParts">,
  signal: AbortSignal,
  paceMs = 1_000,
): Promise<void> {
  let first = true;
  for (const row of bilibiliSeriesToAsk(db)) {
    if (!first) await pause(paceMs, signal);
    first = false;
    if (signal.aborted) return;
    const part = seriesVideoRows(db, row.userId, row.id).find((video) => video.sourceUrl);
    const canonicalUrl = part?.sourceUrl ? firstPartUrl(part.sourceUrl) : undefined;
    if (!canonicalUrl) continue;
    try {
      const listed = await platforms.bilibiliParts(
        { platform: "bilibili", canonicalUrl, sourceKey: `${row.sourceKey}:p1` },
        AbortSignal.any([signal, AbortSignal.timeout(ASK_TIMEOUT_MS)]),
      );
      if (signal.aborted) return;
      updateSeriesSource(db, row.id, {
        sourceTitle: partTitle(listed.title, ""),
        partsTotal: Math.max(1, listed.parts.length),
        sourceUrl: canonicalUrl,
      });
    } catch {
      // Gone, refused, or slow: the guess stays.
    }
  }
}

/** Both, as the API runs them once when it starts. */
export async function backfillSeries(
  db: Db,
  platforms: Pick<Platforms, "bilibiliParts">,
  signal: AbortSignal,
): Promise<void> {
  groupLegacySeries(db);
  await refreshBilibiliSeries(db, platforms, signal);
}
