import type { VideoDetail } from "@verbatim/contract";
import { formatTimestamp, type Paragraph, speakerLabel } from "@verbatim/core";
import type { PanelPosition } from "../lib/prefs";

// Decisions the in-page panel makes that do not need a page: kept apart so they can be tested.

export type PanelTab = "notes" | "transcript";

/**
 * The tab a panel opens on until the person picks one: the notes whenever there are notes to read
 * or being written, else the transcript once there is one (or its failure to act on), else the
 * notes (which say they come after the transcript).
 */
export function defaultTab(
  video: Pick<VideoDetail, "transcript" | "notes" | "transcriptInfo">,
  hasPreviousNotes: boolean,
): PanelTab {
  const notes = video.notes.state;
  if (notes === "ready" || notes === "generating" || (notes === "queued" && hasPreviousNotes)) {
    return "notes";
  }
  if (
    video.transcript.state === "ready" ||
    video.transcript.state === "failed" ||
    video.transcriptInfo !== null
  ) {
    return "transcript";
  }
  return "notes";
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
