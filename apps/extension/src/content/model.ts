import type { VideoDetail } from "@verbatim/contract";
import { formatTimestamp, type Paragraph, speakerLabel } from "@verbatim/core";
import type { VideoAction } from "../lib/messages";
import type { PanelPosition } from "../lib/prefs";

// Decisions the in-page panel makes that do not need a page: kept apart so they can be tested.

export type PanelTab = "notes" | "transcript";

/** What the panel is in the middle of doing for the person. */
export type Busy = VideoAction | "import" | null;

/**
 * The tab a panel shows a video on. It is chosen once, when the video first appears in an open
 * panel, and after that only the person changes it — a tab that switches by itself while a video
 * is being worked on takes the text away from under the reader. So it is the notes when there are
 * notes to read or being written, and otherwise the transcript: what is there to read now, what
 * will be there first, or the failure to act on.
 */
export function defaultTab(video: Pick<VideoDetail, "notes">, hasPreviousNotes: boolean): PanelTab {
  const notes = video.notes.state;
  if (notes === "ready" || notes === "generating" || (notes === "queued" && hasPreviousNotes)) {
    return "notes";
  }
  return "transcript";
}

export const DEFAULT_POSITION: PanelPosition = { right: 16, top: 72 };
const EDGE = 8;
/** At least this much of the panel stays reachable below its top edge. */
const MIN_VISIBLE_HEIGHT = 160;

/** Keeps the panel inside the viewport, whatever was stored or dragged. */
export function clampPosition(
  position: PanelPosition,
  viewport: { width: number; height: number },
  panelWidth: number,
): PanelPosition {
  const clamp = (value: number, max: number) => Math.round(Math.min(Math.max(value, EDGE), max));
  return {
    right: clamp(position.right, Math.max(EDGE, viewport.width - panelWidth - EDGE)),
    top: clamp(position.top, Math.max(EDGE, viewport.height - MIN_VISIBLE_HEIGHT)),
  };
}

/** The transcript as plain text for the clipboard: one paragraph per block, each with its time. */
export function transcriptText(paragraphs: readonly Paragraph[]): string {
  return paragraphs
    .map((p) => {
      const who = p.speaker === undefined ? "" : `${speakerLabel(p.speaker)}：`;
      return `[${formatTimestamp(p.startMs)}] ${who}${p.text}`;
    })
    .join("\n\n");
}
