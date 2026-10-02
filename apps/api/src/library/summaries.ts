import type { Notes, VideoDetail, VideoSummary } from "@verbatim/contract";
import { coverPath, notesState, transcriptState, type VideoStatusInput } from "@verbatim/core";
import {
  type Conn,
  findMediaFile,
  findTranscript,
  loadStatusInputs,
  type NotesRow,
  runningNotesLive,
  type TranscriptRow,
  type VideoRow,
} from "@verbatim/db";

function toSummary(video: VideoRow, status: VideoStatusInput): VideoSummary {
  return {
    id: video.id,
    title: video.title,
    platform: video.platform,
    sourceUrl: video.sourceUrl,
    durationMs: video.durationMs,
    createdAt: video.createdAt.toISOString(),
    transcript: transcriptState(status),
    notes: notesState(status),
    coverUrl: coverPath(video.id, video.coverAt),
  };
}

export function summaries(conn: Conn, userId: string, rows: readonly VideoRow[]): VideoSummary[] {
  const inputs = loadStatusInputs(
    conn,
    userId,
    rows.map((r) => r.id),
  );
  return rows.map((row) => {
    const status = inputs.get(row.id);
    if (!status) throw new Error(`status missing for video ${row.id}`);
    return toSummary(row, status);
  });
}

export function summary(conn: Conn, video: VideoRow): VideoSummary {
  const [only] = summaries(conn, video.userId, [video]);
  if (!only) throw new Error("summary missing");
  return only;
}

export function detail(
  conn: Conn,
  video: VideoRow,
  mediaAvailable: (path: string) => boolean,
  now: number,
): VideoDetail {
  const transcript = findTranscript(conn, video.id);
  const media = findMediaFile(conn, video.id);
  const available =
    media !== undefined && media.expiresAt.getTime() > now && mediaAvailable(media.path);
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
          segmentCount: transcript.segmentCount,
          revision: transcript.revision,
        }
      : null,
    media: {
      available,
      expiresAt: available && media ? media.expiresAt.toISOString() : null,
    },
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
