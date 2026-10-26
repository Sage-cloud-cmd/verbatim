import type { Notes, VideoDetail, VideoSummary } from "@verbatim/contract";
import { coverPath, notesState, transcriptState, type VideoStatusInput } from "@verbatim/core";
import {
  type Conn,
  findTranscript,
  loadStatusInputs,
  type NotesRow,
  runningNotesLive,
  type SeriesPlace,
  seriesPlaces,
  speakersPending,
  type TranscriptRow,
  type VideoRow,
} from "@verbatim/db";

function toSummary(
  video: VideoRow,
  status: VideoStatusInput,
  place: SeriesPlace | undefined,
): VideoSummary {
  return {
    id: video.id,
    title: video.title,
    platform: video.platform,
    sourceUrl: video.sourceUrl,
    durationMs: video.durationMs,
    createdAt: video.createdAt.toISOString(),
    transcribedAt: status.transcript ? new Date(status.transcript.updatedAt).toISOString() : null,
    transcriptRevision: status.transcript?.revision ?? null,
    transcript: transcriptState(status),
    notes: notesState(status),
    coverUrl: coverPath(video.id, video.coverAt),
    series: place ?? null,
  };
}

export function summaries(conn: Conn, userId: string, rows: readonly VideoRow[]): VideoSummary[] {
  const ids = rows.map((r) => r.id);
  const inputs = loadStatusInputs(conn, userId, ids);
  // Read afresh rather than from `rows`: a row may predate the video's being put in a series.
  const places = seriesPlaces(conn, userId, ids);
  return rows.map((row) => {
    const status = inputs.get(row.id);
    if (!status) throw new Error(`status missing for video ${row.id}`);
    return toSummary(row, status, places.get(row.id));
  });
}

export function summary(conn: Conn, video: VideoRow): VideoSummary {
  const [only] = summaries(conn, video.userId, [video]);
  if (!only) throw new Error("summary missing");
  return only;
}

/** The most `VideoDetail.transcriptInfo.gaps` holds. */
const MAX_GAPS = 200;

const isMs = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * The stretches the transcript has no text for, from `transcripts.gaps` (JSON `[[startMs, endMs],
 * …]`, written by the worker). Read defensively: what is not a well-formed stretch is left out, and
 * an unreadable column is no gaps rather than a video that cannot be shown.
 */
function gapsOf(raw: string | null): { startMs: number; endMs: number }[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const gaps: { startMs: number; endMs: number }[] = [];
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [startMs, endMs]: unknown[] = item;
    if (!isMs(startMs) || !isMs(endMs) || endMs <= startMs) continue;
    gaps.push({ startMs, endMs });
    if (gaps.length === MAX_GAPS) break;
  }
  return gaps;
}

/** A video's full record; what is on disk (`media`, `transcribeAgain`) the caller has looked up. */
export function detail(
  conn: Conn,
  video: VideoRow,
  files: Pick<VideoDetail, "media" | "transcribeAgain">,
): VideoDetail {
  const transcript = findTranscript(conn, video.id);
  const gaps = gapsOf(transcript?.gaps ?? null);
  const brief = summary(conn, video);
  const live =
    brief.notes.state === "generating"
      ? runningNotesLive(conn, video.userId, video.id)
      : { draft: null, thinking: null };
  return {
    ...brief,
    language: video.language ?? transcript?.language ?? null,
    transcriptInfo: transcript
      ? {
          origin: transcript.origin,
          engine: transcript.engine,
          ...(transcript.backupBecause ? { backupBecause: transcript.backupBecause } : {}),
          ...(gaps.length > 0 ? { gaps } : {}),
          ...(transcript.speakersMissing ? { speakersMissing: transcript.speakersMissing } : {}),
          segmentCount: transcript.segmentCount,
          revision: transcript.revision,
          updatedAt: transcript.updatedAt.toISOString(),
          ...(speakersPending(transcript) ? { speakersPending: true } : {}),
        }
      : null,
    ...files,
    notesDraft: live.draft,
    notesThinking: live.thinking,
  };
}

export function toNotes(row: NotesRow, transcript: TranscriptRow | undefined): Notes {
  return {
    markdown: row.markdown,
    revision: row.revision,
    edited: row.edited,
    model: row.model,
    stale: transcript !== undefined && row.transcriptRevision !== transcript.revision,
    updatedAt: row.updatedAt.toISOString(),
  };
}
