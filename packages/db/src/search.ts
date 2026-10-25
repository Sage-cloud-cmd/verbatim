import type { Platform } from "@verbatim/contract";
import { ftsPhrase, likePattern, searchMode } from "@verbatim/core";
import { sql } from "drizzle-orm";
import type { Conn } from "./open";

export type TitleMatch = {
  videoId: string;
  title: string;
  platform: Platform;
  sourceUrl: string | null;
  /** ms since the epoch, as stored. */
  coverAt: number | null;
};
export type SegmentMatch = TitleMatch & { startMs: number; text: string };

/** Which kind of hit a search page starts with. */
export type SearchOrder = "lines_first" | "titles_first";

/** A video with matches, and how many (its lines and its title), for `SearchResult.videos`. */
export type VideoHits = { videoId: string; title: string; hits: number };

/** How many of one video's lines a page shows before the next video's turn. */
export const LINES_PER_TURN = 3;
/** The most videos `searchPage` lists with their match counts. */
export const MAX_VIDEO_HITS = 50;

/**
 * One page of matches, scoped before LIMIT, with how many there are in all.
 *
 * Across the library (no `videoId`) videos take turns: each video's first few lines (in spoken
 * order, `LINES_PER_TURN`), then the next video's, then each one's next few, so a lesson that says
 * the term forty times cannot fill the first page alone. Within a turn the video with more matches
 * goes first, then the newer one. `videos` lists every video with a match and how many it has,
 * most first (at most `MAX_VIDEO_HITS`); `total` counts them all.
 *
 * `lines_first` is evidence before names, what MCP's `search_videos` promises. `titles_first` is
 * for a person looking through their library: a word said all through a course would otherwise
 * fill every page with its lines and push the videos that are named after it to the very end.
 * Within one video (`videoId`) its lines come in spoken order and its own title after them (its
 * title is no evidence); `videos` is then null.
 *
 * The order is total (ties end on the line's index), so paging by offset neither repeats nor
 * skips a match while the library stays as it is.
 */
export function searchPage(
  conn: Conn,
  userId: string,
  query: string,
  videoId: string | undefined,
  offset: number,
  limit: number,
  order: SearchOrder = "lines_first",
) {
  const scope = videoId === undefined ? sql`1 = 1` : sql`v.id = ${videoId}`;
  const titlesFirst = order === "titles_first" && videoId === undefined;
  const lineRank = sql.raw(titlesFirst ? "1" : "0");
  const titleRank = sql.raw(titlesFirst ? "0" : "1");
  const phrase = searchMode(query) === "fts";
  const segmentFrom = phrase
    ? sql`segments_fts JOIN segments s ON s.id = segments_fts.rowid JOIN videos v ON v.id = s.video_id`
    : sql`segments s JOIN videos v ON v.id = s.video_id`;
  const segmentWhere = phrase
    ? sql`segments_fts MATCH ${ftsPhrase(query)}`
    : sql`s.text LIKE ${likePattern(query)} ESCAPE '\\'`;
  const matches = sql`
    SELECT v.id AS videoId, v.title, v.platform, v.source_url AS sourceUrl, v.cover_at AS coverAt,
           s.start_ms AS startMs, s.text AS snippet, 'transcript' AS match, t.revision AS transcriptRevision,
           ${lineRank} AS kind, v.created_at AS created, s.idx AS idx
    FROM ${segmentFrom} JOIN transcripts t ON t.video_id = v.id WHERE v.user_id = ${userId} AND ${scope} AND ${segmentWhere}
    UNION ALL
    SELECT v.id, v.title, v.platform, v.source_url, v.cover_at, NULL, v.title, 'title', NULL,
           ${titleRank}, v.created_at, -1
    FROM videos v WHERE v.user_id = ${userId} AND ${scope} AND v.title LIKE ${likePattern(query)} ESCAPE '\\'`;
  type Hit = TitleMatch & {
    startMs: number | null;
    snippet: string;
    match: "title" | "transcript";
    transcriptRevision: number | null;
  };
  if (videoId !== undefined) {
    const total = conn.all<{ n: number }>(sql`SELECT count(*) AS n FROM (${matches})`)[0]?.n ?? 0;
    const hits = conn.all<Hit>(
      sql`SELECT * FROM (${matches}) ORDER BY kind, created DESC, videoId DESC, idx LIMIT ${limit} OFFSET ${offset}`,
    );
    return { hits, total, videos: null };
  }
  // Lines and titles that match, as keys only: what they are counted and ordered by. What a page
  // shows of them is read afterwards, for its own few rows, so no sort carries their text.
  const keys = sql`
    SELECT s.id AS segmentId, v.id AS videoId, v.created_at AS created, s.idx AS idx, ${lineRank} AS kind
    FROM ${segmentFrom} WHERE v.user_id = ${userId} AND ${segmentWhere}
    UNION ALL
    SELECT NULL, v.id, v.created_at, -1, ${titleRank}
    FROM videos v WHERE v.user_id = ${userId} AND v.title LIKE ${likePattern(query)} ESCAPE '\\'`;
  const counted = conn.all<VideoHits>(sql`
    SELECT c.videoId AS videoId, v.title AS title, c.hits AS hits
    FROM (SELECT videoId, count(*) AS hits FROM (${keys}) GROUP BY videoId) AS c
    JOIN videos v ON v.id = c.videoId
    ORDER BY c.hits DESC, v.created_at DESC, c.videoId DESC`);
  // One window over each video's matches, lines and title in the order they are listed. A line's
  // number among its video's lines says which turn it is in: its number in the window, less the
  // title when that comes first. The video's own title is in the first turn.
  const whole = sql`video ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING`;
  const titleBefore = titlesFirst ? sql`sum(k.segmentId IS NULL) OVER (${whole})` : sql.raw("0");
  const perTurn = sql.raw(String(LINES_PER_TURN));
  const ranked = sql`
    SELECT segmentId, videoId, created, idx, kind, videoHits,
      CASE WHEN segmentId IS NULL THEN 0 ELSE (rn - titleBefore - 1) / ${perTurn} END AS turn
    FROM (
      SELECT k.*, row_number() OVER video AS rn, count(*) OVER (${whole}) AS videoHits,
        ${titleBefore} AS titleBefore
      FROM (${keys}) AS k
      WINDOW video AS (PARTITION BY k.videoId ORDER BY k.kind, k.idx)
    )`;
  const turns = (p: string) => {
    const at = sql.raw(p);
    return sql`${at}kind, ${at}turn, ${at}videoHits DESC, ${at}created DESC, ${at}videoId DESC, ${at}idx`;
  };
  const hits = conn.all<Hit>(sql`
    SELECT v.id AS videoId, v.title, v.platform, v.source_url AS sourceUrl, v.cover_at AS coverAt,
           s.start_ms AS startMs, CASE WHEN p.segmentId IS NULL THEN v.title ELSE s.text END AS snippet,
           CASE WHEN p.segmentId IS NULL THEN 'title' ELSE 'transcript' END AS match,
           CASE WHEN p.segmentId IS NULL THEN NULL ELSE t.revision END AS transcriptRevision
    FROM (SELECT * FROM (${ranked}) ORDER BY ${turns("")} LIMIT ${limit} OFFSET ${offset}) AS p
    JOIN videos v ON v.id = p.videoId
    LEFT JOIN segments s ON s.id = p.segmentId
    LEFT JOIN transcripts t ON t.video_id = p.videoId
    ORDER BY ${turns("p.")}`);
  return {
    hits,
    total: counted.reduce((sum, video) => sum + video.hits, 0),
    videos: counted.slice(0, MAX_VIDEO_HITS),
  };
}

export function searchTitles(conn: Conn, userId: string, query: string, limit: number) {
  return conn.all<TitleMatch>(sql`
    SELECT id AS videoId, title, platform, source_url AS sourceUrl, cover_at AS coverAt FROM videos
    WHERE user_id = ${userId} AND title LIKE ${likePattern(query)} ESCAPE '\\'
    ORDER BY created_at DESC LIMIT ${limit}`);
}

/**
 * Transcript lines containing `query`, newest video first, in spoken order within a video.
 * Three or more characters go through the trigram FTS index; shorter ones scan with LIKE.
 */
export function searchSegments(conn: Conn, userId: string, query: string, limit: number) {
  if (searchMode(query) === "fts") {
    return conn.all<SegmentMatch>(sql`
      SELECT v.id AS videoId, v.title AS title, v.platform AS platform,
             v.source_url AS sourceUrl, v.cover_at AS coverAt, s.start_ms AS startMs, s.text AS text
      FROM segments_fts f
      JOIN segments s ON s.id = f.rowid
      JOIN videos v ON v.id = s.video_id
      WHERE segments_fts MATCH ${ftsPhrase(query)} AND v.user_id = ${userId}
      ORDER BY v.created_at DESC, s.idx LIMIT ${limit}`);
  }
  return conn.all<SegmentMatch>(sql`
    SELECT v.id AS videoId, v.title AS title, v.platform AS platform,
           v.source_url AS sourceUrl, v.cover_at AS coverAt, s.start_ms AS startMs, s.text AS text
    FROM segments s JOIN videos v ON v.id = s.video_id
    WHERE v.user_id = ${userId} AND s.text LIKE ${likePattern(query)} ESCAPE '\\'
    ORDER BY v.created_at DESC, s.idx LIMIT ${limit}`);
}
