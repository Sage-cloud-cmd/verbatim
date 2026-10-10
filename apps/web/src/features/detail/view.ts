// What a video's page can draw before its own request has answered: the summary a list already
// holds stands in, and the parts only the full record knows are marked as not known yet rather
// than guessed. Pure, so the rules can be tested.
import type { VideoDetail, VideoSummary } from "@verbatim/contract";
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
 * Whether the player can be drawn already. A platform's own player needs only the link, which the
 * summary has; our own audio, or the note that there is none, has to wait for the full record.
 */
export function playerKnown({ video, complete }: VideoView): boolean {
  if (complete) return true;
  const { kind } = choosePlayback(video, false);
  return kind === "bilibili" || kind === "youtube" || kind === "douyin";
}
