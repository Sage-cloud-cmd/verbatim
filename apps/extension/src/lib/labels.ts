import type { NotesState, TranscriptState } from "@verbatim/contract";

// Short Chinese status lines for the popup and the in-page panel.

export function transcriptStatus(state: TranscriptState): string {
  switch (state.state) {
    case "queued":
      return state.position === null ? "排队中" : `排队中（第 ${state.position} 位）`;
    case "fetching":
      return "正在获取音频";
    case "transcribing":
      return `转录中 ${state.progress}%`;
    case "ready":
      return "转录完成";
    case "failed":
      return "转录失败，可以在详情页重试";
  }
}

export function notesStatus(state: NotesState): string {
  switch (state.state) {
    case "waiting":
      return "笔记等转录完成后生成";
    case "unconfigured":
      return "没有配置 LLM，不生成笔记";
    case "none":
      return "还没有笔记，可以在详情页生成";
    case "queued":
      return "笔记排队中";
    case "generating":
      return `笔记生成中 ${state.progress}%`;
    case "ready":
      return state.stale ? "笔记可能过时（转录更新过）" : "笔记已生成";
    case "failed":
      return "笔记生成失败";
  }
}

/** Still moving: worth polling again. */
export function inProgress(transcript: TranscriptState, notes: NotesState): boolean {
  return (
    ["queued", "fetching", "transcribing"].includes(transcript.state) ||
    ["queued", "generating"].includes(notes.state)
  );
}
