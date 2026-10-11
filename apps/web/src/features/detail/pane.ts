// Which of 转录 and 笔记 a video's page shows on a narrow screen, where they take turns: the one
// the person read last opens first, and the 笔记 switch says when notes are being written.
import type { VideoDetail } from "@verbatim/contract";

export type Pane = "transcript" | "notes";
type NotesState = VideoDetail["notes"]["state"];

const KEY = "verbatim:detail-pane";

/** The part the person last chose to read in this browser; the transcript when none is kept. */
export function lastPane(): Pane {
  try {
    return localStorage.getItem(KEY) === "notes" ? "notes" : "transcript";
  } catch {
    return "transcript";
  }
}

export function rememberPane(pane: Pane): void {
  try {
    localStorage.setItem(KEY, pane);
  } catch {
    // Not remembered, then: every video opens on the transcript.
  }
}

/**
 * Where a video's page opens. `opensAtTime`: it was opened at a moment of the video (`?t=`),
 * which is a place in the transcript. A video whose notes wait for a transcript that is not
 * there yet has nothing on the notes side, so it opens on the transcript, where the progress is.
 */
export function openingPane(remembered: Pane, opensAtTime: boolean, notes: NotesState): Pane {
  return remembered === "notes" && !opensAtTime && notes !== "waiting" ? "notes" : "transcript";
}

/** What the 笔记 switch has to tell a reader who is on the transcript. */
export type NotesNews = { writing: boolean; fresh: boolean };
export const noNews: NotesNews = { writing: false, fresh: false };

/**
 * The news after the notes' state or the shown part changed (the same object when nothing did).
 * `fresh`: notes that were being written have been written since the person last looked at the
 * notes; it goes away when they do.
 */
export function followNews(news: NotesNews, state: NotesState | undefined, pane: Pane): NotesNews {
  if (state === undefined) return news;
  const writing = state === "queued" || state === "generating";
  const fresh = pane === "notes" ? false : news.fresh || (news.writing && state === "ready");
  return writing === news.writing && fresh === news.fresh ? news : { writing, fresh };
}

export function notesTabLabel(news: NotesNews, pane: Pane): string {
  if (pane === "notes") return "笔记";
  if (news.writing) return "笔记 · 写作中";
  return news.fresh ? "笔记 · 已写好" : "笔记";
}
