// What a video's page can draw before its own request has answered: the summary a list already
// holds stands in, and the parts only the full record knows are marked as not known yet rather
// than guessed. Pure, so the rules can be tested.
import type {
  Segment,
  TextSoFar,
  TranscriptState,
  VideoDetail,
  VideoSummary,
} from "@verbatim/contract";
import { formatTimestamp } from "@verbatim/core";
import { choosePlayback } from "./sources";

export type VideoView = {
  video: VideoDetail;
  /**
   * False while only a list's summary is known. `language`, `transcriptInfo`, `media`,
   * `transcribeAgain` and the notes being written are then empty stand-ins: the page must not
   * read "no audio", "cannot be transcribed again" or "no transcript" out of them.
   */
  complete: boolean;
};

/** The video itself when it has been fetched, else the list's summary, else nothing to draw yet. */
export function videoView(
  detail: VideoDetail | undefined,
  summary: VideoSummary | undefined,
): VideoView | null {
  if (detail) return { video: detail, complete: true };
  if (!summary) return null;
  return {
    complete: false,
    video: {
      ...summary,
      language: null,
      transcriptInfo: null,
      media: { available: false, expiresAt: null },
      transcribeAgain: false,
      notesDraft: null,
      notesThinking: null,
    },
  };
}

/**
 * On a narrow screen 转录 and 笔记 take turns in one scrolling page. Where the page goes when one
 * comes forward: back to where it was left; the first time, to its beginning, or nowhere while
 * the page is still above the two (reading the title, at the player).
 */
export function paneScrollTarget(
  remembered: number | undefined,
  current: number,
  paneTop: number,
): number {
  return remembered ?? Math.min(current, paneTop);
}

/**
 * Whether the player can be drawn already. A platform's own player needs only the link, which the
 * summary has; our own audio, or the note that there is none, has to wait for the full record.
 */
export function playerKnown({ video, complete }: VideoView): boolean {
  if (complete) return true;
  const { kind } = choosePlayback(video, false);
  return kind === "bilibili" || kind === "youtube" || kind === "douyin";
}

// ---------------------------------------------------------------- text so far

/**
 * What the page holds of the text a running transcription has recognised so far (`TextSoFar` in
 * the contract, answer after answer): something to read while the rest is still out.
 */
export type TextSoFarHeld = {
  /** From the start of the video, in order, without a gap. */
  segments: Segment[];
  /** Where the page stands in it: sent as `after` with the next request. */
  next: number;
  coveredMs: number;
  durationMs: number | null;
  /**
   * Set once the transcript itself is stored. The text held stays on screen until that
   * transcript has been read, and then gives way to it in one step.
   */
  transcriptRevision: number | null;
};

const NO_TEXT = { segments: [], next: 0, coveredMs: 0 };

/**
 * Adds one answer to what the page holds. What is on screen is only ever continued at its end or
 * replaced as a whole, never patched:
 *   - more sentences that carry on from the last one held are added behind it;
 *   - sentences marked `fromStart` are another text (the first answer, or the backup recognizer
 *     starting over): they replace what was held;
 *   - no sentences and a transcript to read instead: what is held stays for the swap;
 *   - no sentences and no transcript, said `fromStart`: the attempt was given up, or has not got
 *     anywhere yet. Nothing is held.
 * An answer that does not fit what is held (it should not happen) empties it, and the next
 * request starts from the beginning.
 */
export function foldTextSoFar(held: TextSoFarHeld | undefined, answer: TextSoFar): TextSoFarHeld {
  const { durationMs, transcriptRevision } = answer;
  const first = answer.segments[0];
  if (first === undefined) {
    if (transcriptRevision !== null && held && held.segments.length > 0) {
      return held.transcriptRevision === transcriptRevision
        ? held
        : { ...held, transcriptRevision };
    }
    if (!answer.fromStart && held && held.next === answer.next) return held;
    return { ...NO_TEXT, durationMs, transcriptRevision };
  }
  const continues = !answer.fromStart && held !== undefined;
  if (first.index !== (continues ? held.segments.length : 0)) {
    return { ...NO_TEXT, durationMs, transcriptRevision };
  }
  return {
    segments: continues ? [...held.segments, ...answer.segments] : answer.segments,
    next: answer.next,
    coveredMs: answer.coveredMs,
    durationMs,
    transcriptRevision,
  };
}

/**
 * Which text the transcript pane reads from. The transcript whenever there is one to read; the
 * text so far only while the video is being transcribed, and for the moment after, until the
 * transcript that replaces it has arrived. In every other state (queued, fetching, failed) a
 * text so far that is still held belongs to an attempt that is over, and is not shown.
 */
export function whichText(
  transcript: { revision: number | null } | undefined,
  soFar: { segments: readonly unknown[] } | undefined,
  state: TranscriptState["state"],
): "transcript" | "soFar" {
  if (transcript && transcript.revision !== null) return "transcript";
  const live = state === "transcribing" || state === "ready";
  return live && soFar !== undefined && soFar.segments.length > 0 ? "soFar" : "transcript";
}

/**
 * The line that closes the text so far: how far it reaches, and of how much. `finished`: the
 * video itself already says its transcript is ready.
 */
export function soFarLine(
  held: Pick<TextSoFarHeld, "coveredMs" | "durationMs" | "transcriptRevision">,
  finished = false,
): string {
  if (finished || held.transcriptRevision !== null) return "识别完了，正在换成完整的转录…";
  const total = held.durationMs === null ? "" : `，共 ${formatTimestamp(held.durationMs)}`;
  return `后面的还在识别…（已出到 ${formatTimestamp(held.coveredMs)}${total}）`;
}
