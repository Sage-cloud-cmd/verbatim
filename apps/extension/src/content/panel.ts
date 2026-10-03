import type { ApiErrorCode, Notes, VideoDetail, VideoSummary } from "@verbatim/contract";
import { groupParagraphs, type Paragraph } from "@verbatim/core";
import { platformNames, recognizePage, type VideoPage } from "../capture/pages";
import type { Result } from "../lib/api";
import { launcherLabel, statusLine } from "../lib/labels";
import type {
  BackgroundRequest,
  BackgroundResponse,
  PageTarget,
  TabState,
  VideoAction,
} from "../lib/messages";
import { DEFAULT_PREFS, type PanelPosition, type Prefs } from "../lib/prefs";
import {
  BUSY_MS,
  createRefresher,
  IDLE_MS,
  nextRefreshDelay,
  notesDue,
  transcriptDue,
} from "../lib/refresh";
import { ask, contextLost, extensionAlive } from "../lib/runtime";
import { button, h, trusted } from "./dom";
import { createLauncher } from "./launcher";
import {
  clampPosition,
  DEFAULT_POSITION,
  defaultTab,
  type PanelTab,
  transcriptText,
} from "./model";
import { createFollow, seekPage } from "./playback";
import { css } from "./styles";
import {
  type Busy,
  connectView,
  importView,
  loadingView,
  notesView,
  paragraphRows,
  problemView,
  progressBlock,
  staleView,
  transcriptTop,
  type ViewActions,
} from "./views";

const HOST_TAG = "verbatim-ui";
const CONNECTION_LOST = "和扩展的连接断了，请刷新页面后再试。";

/** The extension was reloaded or updated under this page: this script can no longer reach it. */
class StaleExtension extends Error {}

/** `ask`, telling an orphaned script (extension reloaded) apart from an ordinary failure. */
async function call<M extends BackgroundRequest>(
  message: M,
): Promise<BackgroundResponse[M["type"]]> {
  if (!extensionAlive()) throw new StaleExtension();
  try {
    const answer = await ask(message);
    if (answer === undefined) throw new Error("no answer");
    return answer;
  } catch (error) {
    if (contextLost(error)) throw new StaleExtension();
    throw error;
  }
}

/** Only `VideoSummary` fields are known right after an import; the rest arrive on the next read. */
function provisionalDetail(video: VideoSummary): VideoDetail {
  return {
    ...video,
    language: null,
    transcriptInfo: null,
    media: { available: false, expiresAt: null },
    // Known on the next read; until then the panel offers no 「重新转录」 it might have to refuse.
    transcribeAgain: false,
    notesDraft: null,
    notesThinking: null,
  };
}

/**
 * Verbatim on a video page: the launcher at the right edge and the reading panel. One state for
 * both — the page's lookup while the panel is closed; the video, its transcript and its notes while
 * it is open — refreshed by the shared policy in `lib/refresh.ts`. Everything goes through the
 * background worker; this script never sees the token.
 */
export function createPageUi() {
  // ------------------------------------------------------------------ elements

  // A previous copy of this script, orphaned when the extension was reloaded, leaves its own UI.
  for (const old of document.querySelectorAll(`${HOST_TAG}, verbatim-panel`)) old.remove();

  const host = document.createElement(HOST_TAG);
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = css;

  const launcher = createLauncher(() => setOpen(true));

  const title = h("div", { class: "title" });
  const status = h("div", { class: "status" });
  const copyButton = button("复制", () => void copy(), { class: "tool", title: "复制当前内容" });
  const detailButton = button("详情页", () => openPage("detail"), {
    class: "tool",
    title: "在 Verbatim 打开详情页",
  });
  const closeButton = button("×", () => setOpen(false), { class: "tool close", title: "收起" });
  closeButton.setAttribute("aria-label", "收起");
  const head = h(
    "header",
    { class: "head" },
    title,
    h("div", { class: "tools" }, copyButton, detailButton, closeButton),
    status,
  );

  const progress = h("div", { class: "progress" });
  const notesTab = h("button", { text: "笔记", attrs: { role: "tab" } });
  const transcriptTab = h("button", { text: "原文", attrs: { role: "tab" } });
  const tabs = h(
    "div",
    { class: "tabs", attrs: { role: "tablist" } },
    h("span", { class: "thumb", attrs: { "aria-hidden": "true" } }),
    notesTab,
    transcriptTab,
  );
  const single = h("div", { class: "view" });
  const notesBody = h("div");
  const notesPane = h("div", { class: "view", attrs: { role: "tabpanel" } }, notesBody);
  const transcriptHead = h("div");
  const transcriptList = h("div");
  const transcriptPane = h(
    "div",
    { class: "view", attrs: { role: "tabpanel", tabindex: "-1" } },
    transcriptHead,
    transcriptList,
  );
  const resume = button("回到当前位置", () => follow.resume(), { class: "resume" });
  resume.hidden = true;
  // A newer extension on the server: one quiet line under everything, never in the way.
  const updateText = h("span");
  const updateBar = h(
    "p",
    { class: "update" },
    updateText,
    " · ",
    button("去更新", () => openPage("connect"), {
      class: "update-link",
      title: "在 Verbatim 网站上更新扩展",
    }),
  );
  updateBar.hidden = true;
  const panel = h(
    "section",
    { class: "panel", attrs: { "aria-label": "Verbatim" } },
    head,
    progress,
    tabs,
    single,
    notesPane,
    transcriptPane,
    updateBar,
    resume,
  );
  panel.hidden = true;
  shadow.append(style, launcher.node, panel);
  document.documentElement.append(host);

  // ------------------------------------------------------------------ state

  let page: VideoPage | null = recognizePage(location.href);
  /** The page's last lookup. */
  let tab: TabState | null = null;
  /** From the last lookup; kept while the page moves between videos. */
  let newVersion: string | null = null;
  let videoId: string | null = null;
  let detail: VideoDetail | null = null;
  let detailProblem: { message: string; code: ApiErrorCode | null } | null = null;
  let paragraphs: Paragraph[] | null = null;
  let shownRevision: number | null = null;
  let transcriptProblem: string | null = null;
  let notes: Notes | null = null;
  let notesReadOnce = false;
  let notesProblem: string | null = null;
  let busy: Busy = null;
  let actionError: { action: Exclude<Busy, null>; message: string } | null = null;
  let confirming = false;
  /** The tab the person picked in this panel session; until then the panel picks. */
  let pickedTab: PanelTab | null = null;
  let shownTab: PanelTab | null = null;
  let open = false;
  let stale = false;
  let prefs: Prefs = DEFAULT_PREFS;
  let position: PanelPosition = DEFAULT_POSITION;
  /** Bumped whenever the page shows another video: answers for the previous one are dropped. */
  let generation = 0;

  function forgetVideo(): void {
    generation++;
    videoId = null;
    detail = null;
    detailProblem = null;
    paragraphs = null;
    shownRevision = null;
    transcriptProblem = null;
    notes = null;
    notesReadOnce = false;
    notesProblem = null;
    busy = null;
    actionError = null;
    confirming = false;
  }

  // ------------------------------------------------------------------ refresh

  const refresher = createRefresher(refresh, {
    now: () => Date.now(),
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });

  async function refresh(): Promise<number | null> {
    // Nothing on screen to keep current: no video page, the launcher off and the panel closed.
    if (stale || !page || (!open && !prefs.launcher)) return null;
    const visible = document.visibilityState === "visible";
    if (!visible) return null;
    const mine = generation;
    try {
      if (!open || videoId === null) {
        const state = await call({ type: "page_state" });
        if (mine !== generation) return null;
        tab = state;
        newVersion = state.newVersion;
        if (!open || !state.video) {
          if (open && state.importing && busy === null) void importPage();
          render();
          return nextRefreshDelay(open ? null : state.video, visible);
        }
        videoId = state.video.id;
      }
      const id = videoId;
      const answer = await call({ type: "panel_video", videoId: id });
      if (mine !== generation) return null;
      if (!answer.ok) {
        if (answer.code === "not_found") {
          // Deleted on the website: look the page up again.
          forgetVideo();
          return 0;
        }
        detailProblem = { message: answer.message, code: answer.code ?? null };
        render();
        // Keep trying, but not at draft speed against a server that is not answering, and only
        // now and then while the token is refused.
        if (answer.code === "unauthorized") return IDLE_MS;
        const delay = nextRefreshDelay(detail, visible);
        return delay === null ? null : Math.max(BUSY_MS, delay);
      }
      const video = answer.value;
      detail = video;
      detailProblem = null;
      if (tab) tab = { ...tab, video };
      await readTranscript(video, mine);
      await readNotes(video, mine);
      if (mine !== generation) return null;
      render();
      return nextRefreshDelay(video, visible);
    } catch (error) {
      if (error instanceof StaleExtension) {
        goStale();
        return null;
      }
      return IDLE_MS;
    }
  }

  async function readTranscript(video: VideoDetail, mine: number): Promise<void> {
    const readable = video.transcript.state === "ready" || video.transcriptInfo !== null;
    if (!readable) {
      paragraphs = null;
      shownRevision = null;
      transcriptProblem = null;
      return;
    }
    if (!transcriptDue(video, shownRevision)) return;
    const answer = await call({ type: "panel_transcript", videoId: video.id });
    if (mine !== generation) return;
    if (answer.ok) {
      paragraphs = groupParagraphs(answer.value);
      shownRevision = video.transcriptInfo?.revision ?? 0;
      transcriptProblem = null;
    } else {
      transcriptProblem = answer.message;
    }
  }

  async function readNotes(video: VideoDetail, mine: number): Promise<void> {
    const state = video.notes.state;
    if (state === "waiting" || state === "unconfigured" || state === "none") {
      notes = null;
      notesReadOnce = false;
      notesProblem = null;
      return;
    }
    if (!notesDue(video.notes, notesReadOnce)) return;
    const answer = await call({ type: "panel_notes", videoId: video.id });
    if (mine !== generation) return;
    if (answer.ok) {
      notesReadOnce = true;
      notesProblem = null;
      // The same revision is the same text: keep the object, so nothing is drawn again.
      if (answer.value?.revision !== notes?.revision || answer.value?.edited !== notes?.edited) {
        notes = answer.value;
      }
    } else {
      notesProblem = answer.message;
    }
  }

  function goStale(): void {
    if (stale) return;
    stale = true;
    refresher.stop();
    clearInterval(watcher);
    follow.stop();
    launcher.show(null);
    if (open) render();
    else host.remove();
  }

  // ------------------------------------------------------------------ actions

  async function importPage(): Promise<void> {
    if (busy !== null || !page) return;
    const mine = generation;
    busy = "import";
    actionError = null;
    // The launcher says so too, should the panel be closed before the server answers.
    if (tab) tab = { ...tab, importing: true };
    render();
    try {
      const result = await call({ type: "page_import" });
      if (mine !== generation) return;
      if (result.ok) {
        const video = result.value.video;
        videoId = video.id;
        detail = provisionalDetail(video);
        if (tab) tab = { ...tab, video };
      } else {
        actionError = { action: "import", message: result.message };
      }
    } catch (error) {
      if (error instanceof StaleExtension) goStale();
      else if (mine === generation) actionError = { action: "import", message: CONNECTION_LOST };
    } finally {
      if (mine === generation && !stale) {
        busy = null;
        if (tab) tab = { ...tab, importing: false };
        render();
        void refresher.now();
      }
    }
  }

  async function runAction(action: VideoAction): Promise<void> {
    if (busy !== null || videoId === null) return;
    const mine = generation;
    busy = action;
    actionError = null;
    confirming = false;
    render();
    try {
      const result = await call({ type: "video_action", videoId, action });
      if (mine !== generation) return;
      if (result.ok) {
        if (detail) detail = { ...detail, ...result.value };
        if (tab) tab = { ...tab, video: result.value };
      } else {
        actionError = { action, message: result.message };
      }
    } catch (error) {
      if (error instanceof StaleExtension) goStale();
      else if (mine === generation) actionError = { action, message: CONNECTION_LOST };
    } finally {
      if (mine === generation && !stale) {
        busy = null;
        render();
        void refresher.now();
      }
    }
  }

  function regenerate(): void {
    // The website asks before AI notes replace the person's own edits; so does the panel.
    if (notes?.edited && !confirming) {
      confirming = true;
      render();
      return;
    }
    void runAction("regenerate_notes");
  }

  function openPage(target: PageTarget): void {
    const message: BackgroundRequest =
      target === "detail" && videoId !== null
        ? { type: "open_page", target, videoId }
        : { type: "open_page", target };
    call(message).catch((error: unknown) => {
      if (error instanceof StaleExtension) goStale();
    });
  }

  function seek(ms: number): void {
    seekPage(ms);
    follow.resume();
  }

  async function copy(): Promise<void> {
    const text = copyText();
    if (!text) return;
    let copied = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      copied = false;
    }
    copyButton.textContent = copied ? "已复制" : "复制失败";
    setTimeout(() => {
      copyButton.textContent = "复制";
    }, 1_500);
  }

  function copyText(): string {
    if (shownTab === "transcript") return paragraphs ? transcriptText(paragraphs) : "";
    if (detail?.notes.state === "generating" && detail.notesDraft) return detail.notesDraft;
    return notes?.markdown ?? "";
  }

  const actions: ViewActions = {
    connect: () => openPage("connect"),
    manual: () => openPage("options"),
    retryLookup: () => {
      detailProblem = null;
      tab = null;
      render();
      void refresher.now();
    },
    importPage: () => void importPage(),
    settings: () => openPage("settings"),
    retry: () => void runAction("retry"),
    regenerate,
    confirmOverwrite: (go) => {
      if (go) void runAction("regenerate_notes");
      else {
        confirming = false;
        render();
      }
    },
    reload: () => location.reload(),
    seek,
  };

  // ------------------------------------------------------------------ follow playback

  const follow = createFollow({
    scroller: transcriptPane,
    starts: () => paragraphs ?? [],
    row: (index) => (index < 0 ? null : (transcriptList.children[index] as HTMLElement | null)),
    shown: () =>
      open &&
      !stale &&
      shownTab === "transcript" &&
      document.visibilityState === "visible" &&
      (paragraphs?.length ?? 0) > 0,
    offTrack: (off) => {
      resume.hidden = !off || shownTab !== "transcript";
    },
  });

  // ------------------------------------------------------------------ drawing

  /** Rebuilds a container only when what it shows has changed, so scrolling and focus survive. */
  function keyed(container: HTMLElement) {
    let last: string | null = null;
    return (key: string, build: () => Node[]): boolean => {
      if (key === last) return false;
      last = key;
      container.replaceChildren(...build());
      return true;
    };
  }
  const drawSingle = keyed(single);
  const drawProgress = keyed(progress);
  const drawNotes = keyed(notesBody);
  const drawTranscriptHead = keyed(transcriptHead);
  const drawParagraphs = keyed(transcriptList);

  function render(): void {
    renderLauncher();
    if (!open || !page) {
      panel.hidden = true;
      resume.hidden = true;
      shownTab = null;
      return;
    }
    const wasHidden = panel.hidden;
    panel.hidden = false;
    if (wasHidden) place(position);
    renderUpdate();

    // A revoked token shows the way to connect again rather than a stale video.
    const video =
      detail !== null && videoId !== null && detailProblem?.code !== "unauthorized" ? detail : null;
    copyButton.hidden = video === null || stale;
    detailButton.hidden = video === null || stale;
    progress.hidden = video === null || stale;
    tabs.hidden = video === null || stale;
    single.hidden = video !== null && !stale;

    if (stale) {
      setHeader("Verbatim", "", "plain");
      drawSingle("stale", () => staleView(actions));
      showTab(null);
      return;
    }
    if (video === null) {
      setHeader("Verbatim", `${platformNames[page.platform]}视频`, "plain");
      showTab(null);
      if (videoId !== null && detailProblem) {
        const unauthorized = detailProblem.code === "unauthorized";
        drawSingle(`problem:${detailProblem.message}`, () =>
          problemView(detailProblem?.message ?? "", unauthorized, actions),
        );
      } else if (videoId !== null || tab === null) {
        drawSingle("loading", () => loadingView());
      } else if (!tab.paired) {
        drawSingle("connect", () => connectView(actions));
      } else if (tab.problem) {
        const message = tab.problem;
        drawSingle(`problem:${message}`, () =>
          problemView(message, tab?.problemCode === "unauthorized", actions),
        );
      } else {
        const importing = busy === "import" || tab.importing;
        const error = actionError?.action === "import" ? actionError.message : null;
        const current = page;
        drawSingle(`import:${current.pageUrl}:${importing}:${error}`, () =>
          importView(current, importing, error, actions),
        );
      }
      return;
    }

    const line = statusLine(video);
    setHeader(
      video.title,
      detailProblem ? detailProblem.message : line.text,
      detailProblem ? "error" : line.tone,
    );
    drawProgress(JSON.stringify(video.transcript), () => progressBlock(video.transcript));
    progress.hidden = progress.childElementCount === 0;

    const choice = pickedTab ?? defaultTab(video, notes !== null);
    notesTab.toggleAttribute("data-alert", video.notes.state === "failed");
    transcriptTab.toggleAttribute("data-alert", video.transcript.state === "failed");

    const draft = video.notes.state === "generating" ? video.notesDraft : null;
    const notesError = actionError?.action === "regenerate_notes" ? actionError.message : null;
    const stuckToBottom =
      draft !== null && notesPane.scrollHeight - notesPane.scrollTop - notesPane.clientHeight < 40;
    drawNotes(
      JSON.stringify([
        video.id,
        video.notes,
        draft,
        notes?.revision,
        notes?.edited,
        notesProblem,
        busy,
        notesError,
        confirming,
      ]),
      () =>
        notesView(
          {
            state: video.notes,
            draft,
            notes,
            problem: notesProblem,
            busy,
            error: notesError,
            confirming,
          },
          actions,
        ),
    );
    // While the draft grows, a reader at the bottom stays at the bottom.
    if (stuckToBottom) notesPane.scrollTop = notesPane.scrollHeight;

    const readable = video.transcript.state === "ready" || video.transcriptInfo !== null;
    const retryError = actionError?.action === "retry" ? actionError.message : null;
    drawTranscriptHead(
      JSON.stringify([
        video.id,
        video.transcript,
        readable,
        paragraphs === null,
        paragraphs?.length,
        transcriptProblem,
        busy,
        retryError,
        video.transcribeAgain,
      ]),
      () =>
        transcriptTop(
          {
            state: video.transcript,
            readable,
            transcribeAgain: video.transcribeAgain,
            paragraphs,
            problem: transcriptProblem,
            busy,
            error: retryError,
          },
          actions,
        ),
    );
    const list = paragraphs;
    const redrawn = drawParagraphs(`${video.id}:${list === null ? "none" : shownRevision}`, () =>
      list ? paragraphRows(list, seek) : [],
    );
    if (redrawn) follow.redrawn();
    showTab(choice);
  }

  function setHeader(text: string, line: string, tone: string): void {
    title.textContent = text;
    title.title = text;
    status.textContent = line;
    status.dataset.tone = tone;
  }

  function showTab(choice: PanelTab | null): void {
    const before = shownTab;
    shownTab = choice;
    notesPane.hidden = choice !== "notes";
    transcriptPane.hidden = choice !== "transcript";
    tabs.dataset.tab = choice ?? "";
    notesTab.setAttribute("aria-selected", String(choice === "notes"));
    transcriptTab.setAttribute("aria-selected", String(choice === "transcript"));
    copyButton.disabled = copyText() === "";
    if (choice !== "transcript") resume.hidden = true;
    if (choice === "transcript" && before !== "transcript") follow.shownAgain();
  }

  function renderUpdate(): void {
    const shown = !stale && newVersion !== null;
    updateBar.hidden = !shown;
    panel.toggleAttribute("data-update", shown);
    if (shown) updateText.textContent = `扩展有新版本 ${newVersion}`;
  }

  function renderLauncher(): void {
    const shown = !stale && page !== null && !open && prefs.launcher && tab !== null;
    launcher.show(shown && tab ? launcherLabel(tab) : null);
  }

  for (const [node, choice] of [
    [notesTab, "notes"],
    [transcriptTab, "transcript"],
  ] as const) {
    node.type = "button";
    node.addEventListener(
      "click",
      trusted(() => {
        pickedTab = choice;
        render();
      }),
    );
  }

  // ------------------------------------------------------------------ open, close, drag

  function place(next: PanelPosition): void {
    position = clampPosition(
      next,
      { width: window.innerWidth, height: window.innerHeight },
      panel.offsetWidth || 380,
    );
    panel.style.setProperty("--right", `${position.right}px`);
    panel.style.setProperty("--top", `${position.top}px`);
  }

  function setOpen(next: boolean): void {
    if (next === open || (stale && next)) return;
    open = next;
    if (stale) {
      // Nothing more to show until the page is reloaded.
      host.remove();
      return;
    }
    if (open) {
      pickedTab = null;
      confirming = false;
      position = prefs.panelPosition ?? DEFAULT_POSITION;
      if (videoId === null && tab?.video) videoId = tab.video.id;
      render();
      follow.start();
      void refresher.now();
    } else {
      follow.stop();
      render();
    }
  }

  head.addEventListener("pointerdown", (event) => {
    if (!event.isTrusted || event.button !== 0) return;
    if ((event.target as Element | null)?.closest("button, a")) return;
    const start = { x: event.clientX, y: event.clientY, ...position };
    let moved = false;
    head.setPointerCapture(event.pointerId);
    head.classList.add("dragging");
    const move = (e: PointerEvent) => {
      if (!e.isTrusted) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      place({ right: start.right - dx, top: start.top + dy });
    };
    const end = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", end);
      head.removeEventListener("pointercancel", end);
      head.classList.remove("dragging");
      if (!moved) return;
      prefs = { ...prefs, panelPosition: position };
      call({ type: "prefs_set", prefs: { panelPosition: position } }).catch((error: unknown) => {
        if (error instanceof StaleExtension) goStale();
      });
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
  });

  window.addEventListener("resize", () => {
    if (open && !panel.hidden) place(prefs.panelPosition ?? DEFAULT_POSITION);
  });

  // Keys pressed in the panel or on the launcher stay there: the page's shortcuts (space to pause,
  // k, f…) would otherwise fire as well. Esc collapses the panel.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    shadow.addEventListener(type, (event) => {
      if (!event.isTrusted) return;
      event.stopPropagation();
      if (type === "keydown" && (event as KeyboardEvent).key === "Escape") setOpen(false);
    });
  }

  // ------------------------------------------------------------------ page life

  document.addEventListener(
    "visibilitychange",
    trusted(() => {
      if (document.visibilityState === "visible") refresher.soon();
    }),
  );
  window.addEventListener(
    "focus",
    trusted(() => refresher.soon()),
  );

  /** Single-page sites switch videos without reloading: follow the page to its next video. */
  const watcher = setInterval(() => {
    const next = recognizePage(location.href);
    if (next?.pageUrl === page?.pageUrl) return;
    page = next;
    tab = null;
    forgetVideo();
    render();
    if (page) void refresher.now();
  }, 1_000);

  call({ type: "prefs_get" })
    .then((stored) => {
      prefs = stored;
      render();
    })
    .catch((error: unknown) => {
      if (error instanceof StaleExtension) goStale();
    });
  void refresher.now();

  return {
    toggle(): Result<null> {
      if (!page) return { ok: false, message: "这个页面不是支持的视频页面。" };
      setOpen(!open);
      return { ok: true, value: null };
    },
    open(): Result<null> {
      if (!page) return { ok: false, message: "这个页面不是支持的视频页面。" };
      setOpen(true);
      return { ok: true, value: null };
    },
    /** The account or server changed: whatever was shown belonged to the previous one. */
    reset(): void {
      setOpen(false);
      tab = null;
      forgetVideo();
      render();
      void refresher.now();
    },
    applyPrefs(next: Prefs): void {
      const enabled = next.launcher && !prefs.launcher;
      prefs = next;
      render();
      if (enabled) void refresher.now();
    },
    /** A newer copy of this script took over the page: stop everything and leave no UI behind. */
    destroy(): void {
      stale = true;
      refresher.stop();
      clearInterval(watcher);
      follow.stop();
      host.remove();
    },
  };
}
