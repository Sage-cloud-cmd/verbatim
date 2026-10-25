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

type Hit = TitleMatch & {
  startMs: number | null;
  snippet: string;
  match: "title" | "transcript";
  transcriptRevision: number | null;
};

/**
 * One page of matches, with how many there are in all.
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
 * skips a match while the library stays as it is: call it inside a read transaction, so that
 * what is counted and what is read for the page are the same.
 */
export function searchPage(
  conn: Conn,
  userId: string,
  query: string,
  videoId: string | undefined,
  offset: number,
  limit: number,
  order: SearchOrder = "lines_first",
): { hits: Hit[]; total: number; videos: VideoHits[] | null } {
  return videoId === undefined
    ? libraryPage(conn, userId, query, offset, limit, order)
    : videoPage(conn, userId, query, videoId, offset, limit);
}

/** One video's matches, scoped before LIMIT: its lines in spoken order, then its title. */
function videoPage(
  conn: Conn,
  userId: string,
  query: string,
  videoId: string,
  offset: number,
  limit: number,
) {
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
           0 AS kind, v.created_at AS created, s.idx AS idx
    FROM ${segmentFrom} JOIN transcripts t ON t.video_id = v.id WHERE v.user_id = ${userId} AND v.id = ${videoId} AND ${segmentWhere}
    UNION ALL
    SELECT v.id, v.title, v.platform, v.source_url, v.cover_at, NULL, v.title, 'title', NULL,
           1, v.created_at, -1
    FROM videos v WHERE v.user_id = ${userId} AND v.id = ${videoId} AND v.title LIKE ${likePattern(query)} ESCAPE '\\'`;
  const total = conn.all<{ n: number }>(sql`SELECT count(*) AS n FROM (${matches})`)[0]?.n ?? 0;
  const hits = conn.all<Hit>(
    sql`SELECT * FROM (${matches}) ORDER BY kind, created DESC, videoId DESC, idx LIMIT ${limit} OFFSET ${offset}`,
  );
  return { hits, total, videos: null };
}

/** A video of the library with a match: what a page shows of it, and how many matches it has. */
type Matched = TitleMatch & {
  created: number;
  titled: boolean;
  /** Its lines that say the term. */
  lines: number;
  /** Phrase searches: the lowest and highest id among those lines, to ask the index within. */
  firstLine: number | null;
  lastLine: number | null;
  /** Its lines, and its title when that matches too. */
  hits: number;
};

/**
 * Across the library: each video's matches counted (one pass over every video's lines, nothing
 * sorted), the page worked out from the counts alone, and then only the lines it shows read, from
 * the few videos they belong to. A one-character search matches most lines of a library; ranking
 * every one of them to show thirty made it several times slower than the counting it needs.
 */
function libraryPage(
  conn: Conn,
  userId: string,
  query: string,
  offset: number,
  limit: number,
  order: SearchOrder,
) {
  const matched = matchedVideos(conn, userId, query);
  const slots = pageSlots(matched, order === "titles_first", offset, limit);
  const lines = shownLines(conn, query, slots);
  const hits: Hit[] = [];
  for (const { video, rank } of slots) {
    const { videoId, title, platform, sourceUrl, coverAt } = video;
    const shown = { videoId, title, platform, sourceUrl, coverAt };
    if (rank === null) {
      hits.push({
        ...shown,
        startMs: null,
        snippet: title,
        match: "title",
        transcriptRevision: null,
      });
      continue;
    }
    const line = lines.get(videoId)?.get(rank);
    if (line) hits.push({ ...shown, ...line, match: "transcript" });
  }
  return {
    hits,
    total: matched.reduce((sum, video) => sum + video.hits, 0),
    videos: matched
      .slice(0, MAX_VIDEO_HITS)
      .map(({ videoId, title, hits }) => ({ videoId, title, hits })),
  };
}

/** Every video of the person with a match, most matches first, then newest, then by id. */
function matchedVideos(conn: Conn, userId: string, query: string): Matched[] {
  const pattern = likePattern(query);
  const phrase = searchMode(query) === "fts";
  // Without the index, each video's lines are counted where the video's own index leads: one pass
  // over the person's lines, the same reading any search without the index does.
  const counting = phrase
    ? sql`NULL`
    : sql`(SELECT count(*) FROM segments s WHERE s.video_id = v.id AND s.text LIKE ${pattern} ESCAPE '\\')`;
  const rows = conn.all<TitleMatch & { created: number; titled: number; lines: number | null }>(sql`
    SELECT v.id AS videoId, v.title, v.platform, v.source_url AS sourceUrl, v.cover_at AS coverAt,
      v.created_at AS created, v.title LIKE ${pattern} ESCAPE '\\' AS titled, ${counting} AS lines
    FROM videos v WHERE v.user_id = ${userId}`);
  const indexed = phrase
    ? new Map(
        conn
          .all<{ videoId: string; lines: number; firstLine: number; lastLine: number }>(sql`
            SELECT s.video_id AS videoId, count(*) AS lines, min(s.id) AS firstLine, max(s.id) AS lastLine
            FROM segments_fts JOIN segments s ON s.id = segments_fts.rowid JOIN videos v ON v.id = s.video_id
            WHERE segments_fts MATCH ${ftsPhrase(query)} AND v.user_id = ${userId}
            GROUP BY s.video_id`)
          .map((row) => [row.videoId, row]),
      )
    : null;
  const matched: Matched[] = [];
  for (const row of rows) {
    const found = indexed?.get(row.videoId);
    const lines = indexed ? (found?.lines ?? 0) : (row.lines ?? 0);
    const titled = row.titled === 1;
    if (lines === 0 && !titled) continue;
    matched.push({
      videoId: row.videoId,
      title: row.title,
      platform: row.platform,
      sourceUrl: row.sourceUrl,
      coverAt: row.coverAt,
      created: row.created,
      titled,
      lines,
      firstLine: found?.firstLine ?? null,
      lastLine: found?.lastLine ?? null,
      hits: lines + (titled ? 1 : 0),
    });
  }
  return matched.sort(
    (a, b) =>
      b.hits - a.hits ||
      b.created - a.created ||
      (a.videoId < b.videoId ? 1 : a.videoId > b.videoId ? -1 : 0),
  );
}

/** One hit of a page: a video's line by its number among the video's matching lines, or its title. */
type Slot = { video: Matched; rank: number | null };

/**
 * The hits at `[offset, offset + limit)` of the whole order, from the counts alone: titles (one per
 * video named after the term, in video order), and lines turn after turn, each video in turn
 * giving its next `LINES_PER_TURN`; the two kinds in the order `titlesFirst` says.
 */
function pageSlots(
  matched: readonly Matched[],
  titlesFirst: boolean,
  offset: number,
  limit: number,
): Slot[] {
  const end = offset + limit;
  const titles = matched.filter((video) => video.titled);
  const lineCount = matched.reduce((sum, video) => sum + video.lines, 0);
  const slots: Slot[] = [];
  let at = 0;
  for (const kind of titlesFirst ? ["titles", "lines"] : ["lines", "titles"]) {
    const size = kind === "titles" ? titles.length : lineCount;
    const from = Math.max(offset, at) - at;
    const to = Math.min(end, at + size) - at;
    if (from < to) {
      if (kind === "titles") {
        for (const video of titles.slice(from, to)) slots.push({ video, rank: null });
      } else slots.push(...lineSlots(matched, from, to));
    }
    at += size;
  }
  return slots;
}

/** Lines `[from, to)` of the line order: whose they are, and which of that video's lines. */
function lineSlots(matched: readonly Matched[], from: number, to: number): Slot[] {
  const slots: Slot[] = [];
  let active = matched.filter((video) => video.lines > 0);
  // `at`: where in the line order the current video's share of this turn starts.
  let at = 0;
  for (let first = 0; active.length > 0 && at < to; first += LINES_PER_TURN) {
    for (const video of active) {
      const share = Math.min(LINES_PER_TURN, video.lines - first);
      for (let k = Math.max(0, from - at); k < share && at + k < to; k++) {
        slots.push({ video, rank: first + k });
      }
      at += share;
    }
    active = active.filter((video) => video.lines > first + LINES_PER_TURN);
  }
  return slots;
}

type Line = { startMs: number; snippet: string; transcriptRevision: number | null };

/**
 * The lines the page shows, read from each of their videos in spoken order: a video's lines on one
 * page are next to one another in its own order, so one bounded read per video finds them all.
 * By video id, then by the line's number among the video's matching lines.
 */
function shownLines(conn: Conn, query: string, slots: readonly Slot[]) {
  const wanted = new Map<Matched, { from: number; to: number }>();
  for (const { video, rank } of slots) {
    if (rank === null) continue;
    const range = wanted.get(video);
    wanted.set(video, {
      from: Math.min(range?.from ?? rank, rank),
      to: Math.max(range?.to ?? rank + 1, rank + 1),
    });
  }
  const phrase = searchMode(query) === "fts";
  const revision = sql`(SELECT t.revision FROM transcripts t WHERE t.video_id = s.video_id)`;
  const found = new Map<string, Map<number, Line>>();
  for (const [video, { from, to }] of wanted) {
    const rows = conn.all<Line>(
      phrase
        ? sql`
          SELECT s.start_ms AS startMs, s.text AS snippet, ${revision} AS transcriptRevision
          FROM segments_fts JOIN segments s ON s.id = segments_fts.rowid
          WHERE segments_fts MATCH ${ftsPhrase(query)} AND s.video_id = ${video.videoId}
            AND segments_fts.rowid BETWEEN ${video.firstLine ?? 0} AND ${video.lastLine ?? 0}
          ORDER BY s.idx LIMIT ${to - from} OFFSET ${from}`
        : sql`
          SELECT s.start_ms AS startMs, s.text AS snippet, ${revision} AS transcriptRevision
          FROM segments s WHERE s.video_id = ${video.videoId} AND s.text LIKE ${likePattern(query)} ESCAPE '\\'
          ORDER BY s.idx LIMIT ${to - from} OFFSET ${from}`,
    );
    found.set(video.videoId, new Map(rows.map((row, i) => [from + i, row])));
  }
  return found;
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
