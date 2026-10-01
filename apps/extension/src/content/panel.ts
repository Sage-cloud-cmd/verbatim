import type { Notes, Segment, VideoDetail } from "@verbatim/contract";
import { formatTimestamp, groupParagraphs, speakerLabel } from "@verbatim/core";
import { recognizePage } from "../capture/pages";
import { inProgress, notesStatus, transcriptStatus } from "../lib/labels";
import { ask } from "../lib/runtime";
import { renderMarkdown, stampButton } from "./markdown";

const POLL_MS = 3_000;

const css = `
:host { all: initial; }
.panel { position: fixed; top: 72px; right: 16px; z-index: 2147483646; width: 380px;
  max-height: calc(100vh - 96px); display: flex; flex-direction: column; box-sizing: border-box;
  background: #fff; color: #1d1d1f; border: 1px solid rgba(0,0,0,.12); border-radius: 12px;
  box-shadow: 0 12px 32px rgba(0,0,0,.18); overflow-wrap: anywhere;
  font: 14px/1.55 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
@media (prefers-color-scheme: dark) {
  .panel { background: #1f1f22; color: #ececf0; border-color: rgba(255,255,255,.14); }
  .tabs button[aria-selected="true"] { color: #ececf0; }
  .stamp { background: rgba(255,255,255,.1); color: #ececf0; }
}
header { padding: 12px 14px 8px; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 8px; }
.title { font-weight: 600; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical;
  -webkit-line-clamp: 2; }
.status { grid-column: 1 / -1; font-size: 12px; opacity: .7; }
.actions { display: flex; gap: 8px; align-items: center; align-self: start; }
.actions a { font-size: 12px; color: inherit; opacity: .75; }
.close { border: 0; background: none; color: inherit; font-size: 18px; line-height: 1; cursor: pointer; opacity: .6; }
.tabs { display: flex; gap: 4px; padding: 0 10px; border-bottom: 1px solid rgba(127,127,127,.2); }
.tabs button { border: 0; background: none; color: inherit; opacity: .6; padding: 6px 8px; cursor: pointer;
  font: inherit; border-bottom: 2px solid transparent; }
.tabs button[aria-selected="true"] { opacity: 1; border-bottom-color: currentColor; }
.body { overflow-y: auto; padding: 10px 14px 14px; }
.para { margin: 0 0 10px; }
.stamp { border: 0; border-radius: 4px; padding: 0 4px; margin-right: 6px; cursor: pointer;
  background: rgba(0,0,0,.06); color: inherit; font: 12px/1.6 ui-monospace, Menlo, monospace; }
.empty { opacity: .65; }
h2, h3, h4, h5 { margin: 12px 0 6px; font-size: 14px; }
ul { margin: 4px 0 8px; padding-left: 18px; }
p { margin: 4px 0; }
`;

function seek(ms: number): void {
  const video = document.querySelector("video");
  if (!video) return;
  video.currentTime = ms / 1000;
  void video.play().catch(() => undefined);
}

/**
 * Reads an imported video beside the original page: transcript and notes, fetched through the
 * background worker, refreshed every 3 seconds while the transcript or notes are still coming.
 */
export function createPanel() {
  let host: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: ReturnType<typeof setInterval> | undefined;
  /** Bumped on every open / close, so a late answer for an earlier panel is dropped. */
  let generation = 0;

  function close(): void {
    generation++;
    clearTimeout(timer);
    clearInterval(watcher);
    host?.remove();
    host = null;
  }

  function open(videoId: string, pageUrl: string, detailUrl: string): void {
    close();
    const mine = ++generation;
    const alive = () => mine === generation && recognizePage(location.href)?.pageUrl === pageUrl;

    host = document.createElement("verbatim-panel");
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = css;
    const panel = document.createElement("section");
    panel.className = "panel";
    panel.setAttribute("aria-label", "Verbatim");

    const header = document.createElement("header");
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = "Verbatim";
    const actions = document.createElement("div");
    actions.className = "actions";
    const detail = document.createElement("a");
    detail.href = detailUrl;
    detail.target = "_blank";
    detail.rel = "noopener";
    detail.textContent = "详情页";
    const closeButton = document.createElement("button");
    closeButton.className = "close";
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "关闭");
    closeButton.textContent = "×";
    closeButton.addEventListener("click", close);
    actions.append(detail, closeButton);
    const status = document.createElement("div");
    status.className = "status";
    status.textContent = "正在读取…";
    header.append(title, actions, status);

    const tabs = document.createElement("div");
    tabs.className = "tabs";
    tabs.setAttribute("role", "tablist");
    const body = document.createElement("div");
    body.className = "body";
    const transcriptView = document.createElement("div");
    const notesView = document.createElement("div");
    notesView.hidden = true;
    body.append(transcriptView, notesView);
    for (const [label, view] of [
      ["原文", transcriptView],
      ["笔记", notesView],
    ] as const) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(view === transcriptView));
      tab.textContent = label;
      tab.addEventListener("click", () => {
        for (const other of tabs.children)
          other.setAttribute("aria-selected", String(other === tab));
        transcriptView.hidden = view !== transcriptView;
        notesView.hidden = view !== notesView;
      });
      tabs.append(tab);
    }

    panel.append(header, tabs, body);
    shadow.append(style, panel);
    document.documentElement.append(host);

    const empty = (view: HTMLElement, text: string) => {
      const note = document.createElement("p");
      note.className = "empty";
      note.textContent = text;
      view.replaceChildren(note);
    };
    empty(transcriptView, "正在读取原文…");
    empty(notesView, "正在读取笔记…");

    let segmentsShown = false;
    let notesShown: Notes | null = null;

    const showTranscript = (segments: Segment[]) => {
      transcriptView.replaceChildren(
        ...groupParagraphs(segments).map((paragraph) => {
          const row = document.createElement("p");
          row.className = "para";
          row.append(
            stampButton(formatTimestamp(paragraph.startMs), paragraph.startMs, seek),
            paragraph.speaker === undefined
              ? paragraph.text
              : `${speakerLabel(paragraph.speaker)}：${paragraph.text}`,
          );
          return row;
        }),
      );
      if (segments.length === 0) empty(transcriptView, "没有可读的原文。");
    };

    const refresh = async () => {
      const video = await ask({ type: "panel_video", videoId });
      if (!alive()) return;
      if (!video.ok) {
        status.textContent = video.message;
        return;
      }
      const v: VideoDetail = video.value;
      title.textContent = v.title;
      title.title = v.title;
      status.textContent = `${transcriptStatus(v.transcript)} · ${notesStatus(v.notes)}`;

      if (v.transcript.state === "ready" && !segmentsShown) {
        const transcript = await ask({ type: "panel_transcript", videoId });
        if (!alive()) return;
        if (transcript.ok) {
          segmentsShown = true;
          showTranscript(transcript.value);
        } else {
          empty(transcriptView, transcript.message);
        }
      } else if (v.transcript.state !== "ready") {
        empty(transcriptView, `原文还没好：${transcriptStatus(v.transcript)}。`);
      }

      if (
        v.notes.state === "ready" ||
        v.notes.state === "queued" ||
        v.notes.state === "generating"
      ) {
        const notes = await ask({ type: "panel_notes", videoId });
        if (!alive()) return;
        if (notes.ok && notes.value && notes.value.revision !== notesShown?.revision) {
          notesShown = notes.value;
          renderMarkdown(notesView, notes.value.markdown, seek);
        } else if (notes.ok && !notes.value && !notesShown) {
          empty(notesView, notesStatus(v.notes));
        }
      } else if (!notesShown) {
        empty(notesView, notesStatus(v.notes));
      }

      if (inProgress(v.transcript, v.notes)) {
        timer = setTimeout(() => void tick(), POLL_MS);
      }
    };
    const tick = async () => {
      if (!alive()) {
        if (mine === generation) close();
        return;
      }
      await refresh().catch(() => {
        if (alive()) status.textContent = "和扩展的连接断了：刷新页面后再打开面板。";
      });
    };
    // Single-page sites switch videos without reloading; the panel belongs to one video.
    watcher = setInterval(() => {
      if (!alive() && mine === generation) close();
    }, 1_000);
    void tick();
  }

  return { open, close };
}
