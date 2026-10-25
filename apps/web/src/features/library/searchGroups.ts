// Search results by video. The server hands out hits a page at a time, taking turns across videos
// (a few of one video's, then the next video's); the page shows one row per video, with the lines
// that matched under it, each opening the video at its moment. Pure, so the rules can be tested.
import type { SearchHit, SearchResult } from "@verbatim/contract";

/**
 * How many of a video's lines its row shows before 「展开」: one video with many matches must not
 * push the other videos far down the page.
 */
export const FIRST_LINES = 3;

type Line = SearchHit & { startMs: number };

export type HitGroup = {
  videoId: string;
  title: string;
  platform: SearchHit["platform"];
  coverUrl: SearchHit["coverUrl"];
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

/** How many videos the hits come from: the server's list when it gave one, else as loaded. */
export function videoCount(
  groups: readonly HitGroup[],
  videos: SearchResult["videos"],
): { count: number; atLeast: boolean } {
  // The server lists 50 at most: with 50 there may be more.
  if (videos)
    return { count: Math.max(videos.length, groups.length), atLeast: videos.length >= 50 };
  return { count: groups.length, atLeast: false };
}
