import type { ExportFormat } from "@verbatim/contract";
import { DomainError, renderExport, safeFilename, splitHashtags } from "@verbatim/core";
import {
  allSegments,
  type Db,
  findNotes,
  findSeries,
  findVideo,
  seriesVideoRows,
} from "@verbatim/db";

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

/** Every heading one level down, outside code blocks (`######` stays as it is). */
function headingsDown(markdown: string): string {
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      const marks = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence !== null) {
        if (marks && marks[0] === fence[0] && marks.length >= fence.length && line.trim() === marks)
          fence = null;
        return line;
      }
      if (marks) {
        fence = marks;
        return line;
      }
      return line.replace(/^( {0,3})(#{1,5})(?=[ \t\r]|$)/, "$1#$2");
    })
    .join("\n");
}

/**
 * A whole series' transcripts in one file, its parts in order, each under its own title
 * (`第 N 节 · …`): Markdown and text with headings, WebVTT with a `NOTE` before each part, SRT (which
 * has no place for a title) with its cues numbered on through the parts. Each part keeps its own
 * times. A part without a transcript is named in Markdown and text, and left out of subtitles.
 */
export function exportSeries(db: Db, userId: string, id: string, format: ExportFormat): FileReply {
  const row = findSeries(db, userId, id);
  if (!row) throw new DomainError("not_found", "合集不存在");
  const parts = seriesVideoRows(db, userId, row.id).map((video) => ({
    video,
    heading: `第 ${video.seriesIndex ?? 1} 节 · ${splitHashtags(video.title).text}`,
    segments: allSegments(db, video.id),
  }));
  if (!parts.some((part) => part.segments.length > 0)) {
    throw new DomainError("conflict", "这个合集还没有可导出的转录");
  }
  const render = (part: (typeof parts)[number]) =>
    renderExport(format, {
      title: part.heading,
      platform: part.video.platform,
      sourceUrl: part.video.sourceUrl,
      segments: part.segments,
      notesMarkdown: findNotes(db, part.video.id)?.markdown ?? null,
    });
  const missing = (part: (typeof parts)[number]) => `${part.heading}：还没有转录`;
  let body: string;
  let contentType: string;
  let extension: string;
  if (format === "md" || format === "txt") {
    const sections = parts.map((part) => {
      if (part.segments.length === 0)
        return format === "md" ? `## ${missing(part)}\n` : `${missing(part)}\n`;
      const rendered = render(part).body;
      return format === "md" ? headingsDown(rendered) : `${part.heading}\n\n${rendered}`;
    });
    const top = format === "md" ? `# ${row.title}\n\n` : `${row.title}\n\n`;
    body = top + sections.join("\n");
    const sample = renderExport(format, {
      title: "",
      platform: row.platform,
      sourceUrl: null,
      segments: [],
      notesMarkdown: null,
    });
    contentType = sample.contentType;
    extension = sample.extension;
  } else {
    const ready = parts.filter((part) => part.segments.length > 0);
    const rendered = ready.map((part) => ({ part, ...render(part) }));
    contentType = rendered[0]?.contentType ?? "text/plain; charset=utf-8";
    extension = rendered[0]?.extension ?? format;
    if (format === "vtt") {
      body = `WEBVTT\n\n${rendered
        .map(
          ({ part, body: one }) =>
            `NOTE ${part.heading}\n\n${one.replace(/^WEBVTT\n\n/, "").trimEnd()}`,
        )
        .join("\n\n")}\n`;
    } else {
      let n = 0;
      body = `${rendered
        .flatMap(({ body: one }) =>
          one
            .trimEnd()
            .split("\n\n")
            .map((cue) => cue.replace(/^\d+\n/, () => `${++n}\n`)),
        )
        .join("\n\n")}\n`;
    }
  }
  return { body, contentType, filename: `${safeFilename(row.title)}.${extension}` };
}
