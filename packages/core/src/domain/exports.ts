import type { ExportFormat, Platform, Segment } from "@verbatim/contract";
import { groupParagraphs, timestampLink } from "./timeline";

export type ExportInput = {
  title: string;
  platform: Platform;
  sourceUrl: string | null;
  segments: readonly Segment[];
  /** The notes as stored (with plain `[mm:ss]` stamps); null when there are none. */
  notesMarkdown: string | null;
};

export type RenderedExport = { body: string; contentType: string; extension: string };

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/** `HH:MM:SS`, always with hours, as in exported text files. */
export function clockTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** `HH:MM:SS,mmm` (srt) or `HH:MM:SS.mmm` (vtt). */
export function cueTime(ms: number, separator: "," | "."): string {
  const clamped = Math.max(0, Math.round(ms));
  return `${clockTime(clamped)}${separator}${pad(clamped % 1000, 3)}`;
}

const STAMP = /\[(\d{1,2}:\d{2}(?::\d{2})?)\](?!\()/g;

function stampMs(stamp: string): number {
  return stamp.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}

/** Turns bare `[mm:ss]` / `[h:mm:ss]` stamps into links to the source; stamps already linked stay. */
export function linkTimestamps(markdown: string, platform: Platform, sourceUrl: string | null) {
  return markdown.replace(STAMP, (whole, stamp: string) => {
    const link = timestampLink(platform, sourceUrl, stampMs(stamp));
    return link ? `[${stamp}](${link})` : whole;
  });
}

function cues(segments: readonly Segment[], separator: "," | "."): string {
  return segments
    .map(
      (s, i) =>
        `${i + 1}\n${cueTime(s.startMs, separator)} --> ${cueTime(s.endMs, separator)}\n${s.text}`,
    )
    .join("\n\n");
}

/** Subtitle formats keep every segment; text formats use reading paragraphs, as the old exports did. */
export function renderExport(format: ExportFormat, input: ExportInput): RenderedExport {
  switch (format) {
    case "srt":
      return {
        body: `${cues(input.segments, ",")}\n`,
        contentType: "application/x-subrip; charset=utf-8",
        extension: "srt",
      };
    case "vtt":
      return {
        body: `WEBVTT\n\n${cues(input.segments, ".")}\n`,
        contentType: "text/vtt; charset=utf-8",
        extension: "vtt",
      };
    case "txt": {
      const lines = groupParagraphs(input.segments).map(
        (p) => `[${clockTime(p.startMs)}] ${p.text}`,
      );
      return {
        body: `${lines.join("\n")}\n`,
        contentType: "text/plain; charset=utf-8",
        extension: "txt",
      };
    }
    case "md": {
      const lines = groupParagraphs(input.segments).map((p) => {
        const link = timestampLink(input.platform, input.sourceUrl, p.startMs);
        const stamp = link ? `[${clockTime(p.startMs)}](${link})` : `[${clockTime(p.startMs)}]`;
        return `- ${stamp} ${p.text}`;
      });
      const notes = input.notesMarkdown?.trim()
        ? `${linkTimestamps(input.notesMarkdown.trim(), input.platform, input.sourceUrl)}\n\n`
        : "";
      return {
        body: `# ${input.title}\n\n${notes}## 完整转录\n\n${lines.join("\n")}\n`,
        contentType: "text/markdown; charset=utf-8",
        extension: "md",
      };
    }
  }
}
