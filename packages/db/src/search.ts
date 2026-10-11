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

/**
 * Scoped before LIMIT. `lines_first` is evidence before names, what MCP's `search_videos`
 * promises. `titles_first` is for a person looking through their library: a word said all through
 * a course would otherwise fill every page with its lines and push the videos that are named
 * after it to the very end. Within one video its lines always come first (its own title is no
 * evidence).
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
  const total = conn.all<{ n: number }>(sql`SELECT count(*) AS n FROM (${matches})`)[0]?.n ?? 0;
  const hits = conn.all<
    TitleMatch & {
      startMs: number | null;
      snippet: string;
      match: "title" | "transcript";
      transcriptRevision: number | null;
    }
  >(
    sql`SELECT * FROM (${matches}) ORDER BY kind, created DESC, videoId DESC, idx LIMIT ${limit} OFFSET ${offset}`,
  );
  return { hits, total };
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
