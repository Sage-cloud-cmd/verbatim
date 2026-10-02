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
