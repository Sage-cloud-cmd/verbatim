// Search results by video. The server hands out hits a page at a time, taking turns across videos
// (each video's first few lines, then the next video's, then each one's next few); the page shows
// one row per video, with the lines that matched under it, each opening the video at its moment.
// Pure, so the rules can be tested.
import type { SearchHit, SearchResult, SeriesRef } from "@verbatim/contract";

/**
 * How many of a video's lines its row shows before 「展开」: one video with many matches must not
 * push the other videos far down the page.
 */
export const FIRST_LINES = 3;
/** The most videos the server lists with their counts: with that many there may be more. */
const MAX_LISTED = 50;

export type Line = SearchHit & { startMs: number };

export type HitGroup = {
  videoId: string;
  title: string;
  platform: SearchHit["platform"];
  coverUrl: SearchHit["coverUrl"];
  /** The series the video is part of; null for a video on its own. */
  series: SeriesRef | null;
  /** The title itself matched. */
  titleMatch: boolean;
  /** The lines that matched, as loaded so far, in the order they are spoken. */
  lines: Line[];
  /**
   * The lines the row shows until it is opened: the `FIRST_LINES` the server named first (it
   * names a video's best matches first), in the order they are spoken.
   */
  firstLines: Line[];
  /** How many matches the video has in all: the server's count when it gave one, else as loaded. */
  count: number;
};

/**
 * One group per video, in the order the server first named each, with every hit loaded so far
 * (later pages add to the groups already there). `videos`: the server's count per video, when it
 * gave one.
 */
export function groupHits(
  hits: readonly SearchHit[],
  videos: SearchResult["videos"] = undefined,
): HitGroup[] {
  const counts = new Map(videos?.map((v) => [v.videoId, v.hits]));
  const groups = new Map<string, HitGroup>();
  for (const hit of hits) {
    let group = groups.get(hit.videoId);
    if (!group) {
      group = {
        videoId: hit.videoId,
        title: hit.title,
        platform: hit.platform,
        coverUrl: hit.coverUrl,
        series: hit.series ?? null,
        titleMatch: false,
        lines: [],
        firstLines: [],
        count: 0,
      };
      groups.set(hit.videoId, group);
    }
    if (hit.match === "title" || hit.startMs === null) group.titleMatch = true;
    else group.lines.push({ ...hit, startMs: hit.startMs });
  }
  const bySpokenOrder = (a: Line, b: Line) => a.startMs - b.startMs;
  for (const group of groups.values()) {
    // Still in the server's order here: its first are its best.
    group.firstLines = group.lines.slice(0, FIRST_LINES).sort(bySpokenOrder);
    group.lines.sort(bySpokenOrder);
    const loaded = group.lines.length + (group.titleMatch ? 1 : 0);
    group.count = Math.max(loaded, counts.get(group.videoId) ?? 0);
  }
  return [...groups.values()];
}

/** How many lines of the video match in all: its count, less its title when that matched too. */
export const linesInAll = (group: HitGroup): number => group.count - (group.titleMatch ? 1 : 0);

/**
 * A row's lines together with more of the same video's (asked for on their own), each once, in
 * the order they are spoken.
 */
export function withLines(group: HitGroup, more: readonly SearchHit[]): Line[] {
  const lines = new Map(group.lines.map((line) => [line.startMs, line]));
  for (const hit of more) {
    if (hit.videoId !== group.videoId || hit.match === "title" || hit.startMs === null) continue;
    if (!lines.has(hit.startMs)) lines.set(hit.startMs, { ...hit, startMs: hit.startMs });
  }
  return [...lines.values()].sort((a, b) => a.startMs - b.startMs);
}

/**
 * What the next page of the library's hits would bring. `rows`: another video's row, for all the
 * page can tell (the server lists every video with a match, up to 50: then it can tell; else it
 * goes by whether the last page brought one). `videos`: anything but more lines of the videos
 * shown, which each row's 「展开」 asks for itself.
 */
export function nextPageBrings(
  pages: readonly { hits: readonly SearchHit[] }[],
  groups: readonly HitGroup[],
  videos: SearchResult["videos"],
): { rows: boolean; videos: boolean } {
  if (videos && videos.length < MAX_LISTED) {
    const shown = new Set(groups.map((group) => group.videoId));
    const unshown = videos.some((video) => !shown.has(video.videoId));
    return { rows: unshown, videos: unshown };
  }
  const before = new Set(pages.slice(0, -1).flatMap((page) => page.hits.map((hit) => hit.videoId)));
  const added = (pages.at(-1)?.hits ?? []).some((hit) => !before.has(hit.videoId));
  return { rows: added, videos: true };
}

/** How many videos the hits come from: the server's list when it gave one, else as loaded. */
export function videoCount(
  groups: readonly HitGroup[],
  videos: SearchResult["videos"],
): { count: number; atLeast: boolean } {
  if (videos)
    return { count: Math.max(videos.length, groups.length), atLeast: videos.length >= MAX_LISTED };
  return { count: groups.length, atLeast: false };
}
