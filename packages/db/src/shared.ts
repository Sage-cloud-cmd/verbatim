import type { SegmentInput } from "@verbatim/contract";
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { findMediaFile } from "./files";
import type { Conn } from "./open";
import { hasLlm } from "./providers";
import { enqueueJob, isActive, latestJobs } from "./queue";
import { notes, segments, series, transcripts, videos } from "./schema";
import { markSeriesOverviewWanted } from "./series";
import { saveTranscript } from "./transcripts";

/**
 * Where anyone can open a video by its link: a transcript of one is the same whoever asked for it.
 * Uploads and courses bought on 小鹅通 or 学丞 are never shared, whatever their keys say.
 */
export const SHAREABLE_PLATFORMS = ["bilibili", "douyin", "youtube", "web"] as const;

type Platform = (typeof videos.$inferSelect)["platform"];

export function isShareable(platform: Platform): boolean {
  return (SHAREABLE_PLATFORMS as readonly string[]).includes(platform);
}

/**
 * Someone else's finished transcript of the same public video, to be copied in place of
 * recognising it again. Only what the video itself gave: the text with its times and speakers,
 * the engine and language, the source's own titles and length, and the notes the AI wrote from
 * exactly this text. Never what belongs to the person who has it: names they gave, notes they
 * edited, why their recognizer fell back to the backup, why their speakers are missing. The
 * other person's ids stay here: `from` is only for copying their cover and audio files.
 */
export type SharedTranscript = {
  /** The other person's video, for its cover and audio files only. */
  from: string;
  engine: string | null;
  language: string | null;
  segments: SegmentInput[];
  /** The source's title, when the other person did not rename the video. */
  title: string | null;
  durationMs: number | null;
  coverSource: string | null;
  hasCover: boolean;
  /** Audio kept for the player: its path under the media folder. */
  audio: { path: string; mime: string; bytes: number } | null;
  /** The AI's notes of this very text, never edited by anyone. */
  notes: { markdown: string; model: string | null } | null;
  /** The series the source puts the video in, by the source's own words. */
  series: {
    key: string;
    title: string;
    total: number | null;
    url: string | null;
    index: number;
  } | null;
};

/**
 * The latest finished transcript of the video `key` names on `platform` that another person
 * has: recognised in full (nothing missing), its speakers settled. Null for platforms that are
 * not public, for videos without a key, and when nobody else has one.
 */
export function findSharedTranscript(
  conn: Conn,
  video: { userId: string; platform: Platform; sourceKey: string | null },
): SharedTranscript | null {
  if (video.sourceKey === null || !isShareable(video.platform)) return null;
  const found = conn
    .select({ video: videos, transcript: transcripts })
    .from(transcripts)
    .innerJoin(videos, eq(videos.id, transcripts.videoId))
    .where(
      and(
        eq(videos.platform, video.platform),
        eq(videos.sourceKey, video.sourceKey),
        ne(videos.userId, video.userId),
        eq(transcripts.origin, "asr"),
        isNull(transcripts.gaps),
        isNull(transcripts.speakersPendingAt),
      ),
    )
    .orderBy(desc(transcripts.updatedAt))
    .limit(1)
    .get();
  if (!found) return null;
  const { video: source, transcript } = found;
  const rows = conn
    .select()
    .from(segments)
    .where(eq(segments.videoId, source.id))
    .orderBy(segments.idx)
    .all();
  if (rows.length === 0) return null;
  const written = conn.select().from(notes).where(eq(notes.videoId, source.id)).get();
  const media = findMediaFile(conn, source.id);
  const part =
    source.seriesId === null || source.seriesIndex === null
      ? undefined
      : conn.select().from(series).where(eq(series.id, source.seriesId)).get();
  return {
    from: source.id,
    engine: transcript.engine,
    language: transcript.language,
    segments: rows.map((row) => ({
      startMs: row.startMs,
      endMs: row.endMs,
      text: row.text,
      ...(row.speaker === null ? {} : { speaker: row.speaker }),
    })),
    title: source.titleEdited ? null : source.title,
    durationMs: source.durationMs,
    coverSource: source.coverSource,
    hasCover: source.coverAt !== null,
    audio: media ? { path: media.path, mime: media.mime, bytes: media.bytes } : null,
    notes:
      written && !written.edited && written.transcriptRevision === transcript.revision
        ? { markdown: written.markdown, model: written.model }
        : null,
    series:
      part?.sourceTitle != null && source.seriesIndex !== null
        ? {
            key: part.sourceKey,
            title: part.sourceTitle,
            total: part.partsTotal,
            url: part.sourceUrl,
            index: source.seriesIndex,
          }
        : null,
  };
}

/**
 * Stores a shared transcript as the video's own (revision + 1) and its notes with it, or queues
 * notes as for any transcript when none came along (and the owner has an LLM). Call inside a
 * transaction.
 */
export function recordSharedTranscript(
  conn: Conn,
  video: { id: string; userId: string },
  shared: SharedTranscript,
  now = Date.now(),
): { revision: number; notes: "copied" | "queued" | "none" } {
  const revision = saveTranscript(
    conn,
    video.id,
    {
      origin: "asr",
      engine: shared.engine,
      language: shared.language,
      segments: shared.segments,
    },
    now,
  );
  const current = conn.select().from(notes).where(eq(notes.videoId, video.id)).get();
  if (shared.notes && !current?.edited) {
    const row = {
      markdown: shared.notes.markdown,
      revision: (current?.revision ?? 0) + 1,
      edited: false,
      model: shared.notes.model,
      transcriptRevision: revision,
      updatedAt: new Date(now),
    };
    conn
      .insert(notes)
      .values({ videoId: video.id, createdAt: new Date(now), ...row })
      .onConflictDoUpdate({ target: notes.videoId, set: row })
      .run();
    markSeriesOverviewWanted(conn, [video.id], now);
    return { revision, notes: "copied" };
  }
  const pending = isActive(latestJobs(conn, [video.id], "notes").get(video.id));
  if (hasLlm(conn, video.userId) && !current?.edited && !pending) {
    enqueueJob(conn, { videoId: video.id, userId: video.userId, kind: "notes" }, now);
    return { revision, notes: "queued" };
  }
  return { revision, notes: "none" };
}
