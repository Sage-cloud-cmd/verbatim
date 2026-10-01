import type { ExportFormat, Platform, Segment } from "@verbatim/contract";
import { groupParagraphs, speakerLabel, timestampLink } from "./timeline";

export type ExportInput = {
  title: string;
  platform: Platform;
  sourceUrl: string | null;
  segments: readonly Segment[];
  /** The notes as stored (plain `[mm:ss]` stamps and `[mm:ss ~ mm:ss]` ranges); null when none. */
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

const TIME = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}`;
/** `[03:05]`, `[1:02:03]`, or a range `[00:09 ~ 00:34]` whose `~` may also be ～ - – — 至 到. */
const TIME_MARK = new RegExp(String.raw`\[(${TIME})(?:\s*[~～\-–—至到]\s*(${TIME}))?\]`, "g");

/** A time mark as the notes write it. The web page, the Markdown export and MCP all read these. */
export type TimeMark = {
  /** Where the mark starts in the text (its `[`) and how long it is, brackets included. */
  index: number;
  length: number;
  /** The times as written; `end` only for a range. */
  start: string;
  end: string | null;
  startMs: number;
};

function timeMs(time: string): number {
  return time.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1000;
}

/** Every time mark in a text, single stamps and ranges alike, in order. */
export function findTimeMarks(text: string): TimeMark[] {
  return [...text.matchAll(TIME_MARK)].map((match) => {
    const start = match[1] ?? "";
    return {
      index: match.index ?? 0,
      length: match[0].length,
      start,
      end: match[2] ?? null,
      startMs: timeMs(start),
    };
  });
}

/**
 * Turns each bare time mark into a link to where it starts (a range links to its start);
 * marks already linked, and marks `linkFor` has no link for, stay as they are.
 */
export function linkTimeMarks(markdown: string, linkFor: (ms: number) => string | null): string {
  let linked = "";
  let last = 0;
  for (const mark of findTimeMarks(markdown)) {
    const end = mark.index + mark.length;
    if (markdown[end] === "(") continue;
    const link = linkFor(mark.startMs);
    if (!link) continue;
    linked += `${markdown.slice(last, end)}(${link})`;
    last = end;
  }
  return linked + markdown.slice(last);
}

/** Turns bare `[mm:ss]` / `[h:mm:ss]` stamps and ranges into links to the source. */
export function linkTimestamps(markdown: string, platform: Platform, sourceUrl: string | null) {
  return linkTimeMarks(markdown, (ms) => timestampLink(platform, sourceUrl, ms));
}

/** A fence that opens or closes a code block: three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** An ATX heading: up to three spaces, one to six `#`, then a space or the end of the line. */
const HEADING = /^( {0,3})(#{1,6})(?=[ \t\r]|$)/;

/** Each line, and whether it is part of a fenced code block (the fences included). */
function markdownLines(markdown: string): { line: string; code: boolean }[] {
  let fence: string | null = null;
  return markdown.split("\n").map((line) => {
    const marks = FENCE.exec(line)?.[1];
    if (fence === null) {
      if (marks !== undefined) fence = marks;
      return { line, code: fence !== null };
    }
    const closes =
      marks !== undefined &&
      marks[0] === fence[0] &&
      marks.length >= fence.length &&
      line.trim() === marks;
    if (closes) fence = null;
    return { line, code: true };
  });
}

/**
 * Notes with their own `# title` move one level down (`#` → `##` … `######` stays), so the export
 * keeps a single `#`, the video title. Notes without one are left exactly as they are.
 */
function underVideoTitle(notes: string): string {
  const lines = markdownLines(notes);
  if (!lines.some(({ line, code }) => !code && HEADING.exec(line)?.[2] === "#")) return notes;
  return lines
    .map(({ line, code }) =>
      code
        ? line
        : line.replace(HEADING, (whole, indent: string, hashes: string) =>
            hashes.length < 6 ? `${indent}#${hashes}` : whole,
          ),
    )
    .join("\n");
}

/** Text with who says it in front, when speakers were told apart. */
function spoken(text: string, speaker: number | undefined): string {
  return speaker === undefined ? text : `${speakerLabel(speaker)}：${text}`;
}

/** Subtitle cues; a cue names its speaker only where the speaker changes. */
function cues(segments: readonly Segment[], separator: "," | "."): string {
  return segments
    .map((s, i) => {
      const text = s.speaker === segments[i - 1]?.speaker ? s.text : spoken(s.text, s.speaker);
      return `${i + 1}\n${cueTime(s.startMs, separator)} --> ${cueTime(s.endMs, separator)}\n${text}`;
    })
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
        (p) => `[${clockTime(p.startMs)}] ${spoken(p.text, p.speaker)}`,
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
        return `- ${stamp} ${spoken(p.text, p.speaker)}`;
      });
      const notes = input.notesMarkdown?.trim()
        ? `${linkTimestamps(underVideoTitle(input.notesMarkdown.trim()), input.platform, input.sourceUrl)}\n\n`
        : "";
      return {
        body: `# ${input.title}\n\n${notes}## 完整转录\n\n${lines.join("\n")}\n`,
        contentType: "text/markdown; charset=utf-8",
        extension: "md",
      };
    }
  }
}
