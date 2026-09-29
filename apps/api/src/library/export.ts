import type { ExportFormat } from "@verbatim/contract";
import { DomainError, renderExport, safeFilename } from "@verbatim/core";
import { allSegments, type Db, findNotes, findVideo } from "@verbatim/db";

export type FileReply = { body: string | Blob; contentType: string; filename: string };

/** A downloadable rendering of one video's transcript (and notes, for Markdown). */
export function exportVideo(db: Db, userId: string, id: string, format: ExportFormat): FileReply {
  const video = findVideo(db, userId, id);
  if (!video) throw new DomainError("not_found", "视频不存在");
  const segments = allSegments(db, video.id);
  if (segments.length === 0) throw new DomainError("conflict", "还没有可导出的转录");
  const rendered = renderExport(format, {
    title: video.title,
    platform: video.platform,
    sourceUrl: video.sourceUrl,
    segments,
    notesMarkdown: findNotes(db, video.id)?.markdown ?? null,
  });
  return {
    body: rendered.body,
    contentType: rendered.contentType,
    filename: `${safeFilename(video.title)}.${rendered.extension}`,
  };
}
