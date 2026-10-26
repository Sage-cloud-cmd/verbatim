import type { BilibiliPart } from "@verbatim/contract";
import { formatTimestamp, splitHashtags } from "@verbatim/core";
import { platformNames, recognizePage, type XiaoeShopLookup } from "../capture/pages";
import type { Result } from "../lib/api";
import {
  enginesShared,
  importStageText,
  launcherLabel,
  partStateLabel,
  partsHeadline,
  problemText,
  soFarLine,
  statusLine,
} from "../lib/labels";
import type { BackgroundRequest, ImportProgress, PageTarget } from "../lib/messages";
import type { PanelPosition, Prefs } from "../lib/prefs";
import { BUSY_MS, transcriptRevision } from "../lib/refresh";
import { button, h, trusted } from "./dom";
import { createLauncher } from "./launcher";
import { call, StaleExtension } from "./link";
import {
  clampPosition,
  DEFAULT_POSITION,
  defaultTab,
  type PanelTab,
  transcriptText,
} from "./model";
import { createParts, partsDelay } from "./parts";
import { createFollow, seekPage, togglePlayback } from "./playback";
import { createSession } from "./session";
import { css } from "./styles";
import {
  connectView,
  importView,
  loadingView,
  notesView,
  paragraphRows,
  problemView,
  progressBlock,
  slowView,
  soFarFoot,
  staleView,
  transcriptTop,
  type ViewActions,
} from "./views";

const HOST_TAG = "verbatim-ui";

/**
 * Verbatim on a video page: the launcher at the right edge and the reading panel. Both draw the
 * one state kept by the session (`content/session.ts`), which also decides when to ask the server
 * again; this file builds the elements and takes the person's clicks and keys. Everything goes
 * through the background worker; this script never sees the token.
 */
export function createPageUi(xiaoeShop?: XiaoeShopLookup) {
  // ------------------------------------------------------------------ elements

  // A previous copy of this script, orphaned when the extension was reloaded, leaves its own UI.
  for (const old of document.querySelectorAll(`${HOST_TAG}, verbatim-panel`)) old.remove();

  const host = document.createElement(HOST_TAG);
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = css;

  const launcher = createLauncher(() => session.launch());

  const title = h("div", { class: "title" });
  const status = h("div", { class: "status" });
  const copyButton = button("复制", () => void copy(), { class: "tool", title: "复制当前内容" });
  const detailButton = button("详情页", () => openPage("detail"), {
    class: "tool",
    title: "在 Verbatim 打开详情页",
  });
  const closeButton = button("×", () => session.setOpen(false), {
    class: "tool close",
    title: "收起",
  });
  closeButton.setAttribute("aria-label", "收起");
  const head = h(
    "header",
    { class: "head" },
    title,
    h("div", { class: "tools" }, copyButton, detailButton, closeButton),
    status,
  );

  const progress = h("div", { class: "progress" });
  // A Bilibili video in parts: one line offering all of them, and the list of them (选集).
  const partsBar = h("div", { class: "parts-bar" });
  partsBar.hidden = true;
  const partsPane = h("div", { class: "view" });
  partsPane.hidden = true;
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
  const transcriptFoot = h("div");
  // Not focusable: a click in the text leaves the keyboard with the page (space pauses the video).
  const transcriptPane = h(
    "div",
    { class: "view", attrs: { role: "tabpanel" } },
    transcriptHead,
    transcriptList,
    transcriptFoot,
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
    partsBar,
    tabs,
    single,
    partsPane,
    notesPane,
    transcriptPane,
    updateBar,
    resume,
  );
  panel.hidden = true;
  shadow.append(style, launcher.node, panel);
  document.documentElement.append(host);

  // ------------------------------------------------------------------ state

  const session = createSession({
    call,
    clock: {
      now: () => Date.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    page: () => recognizePage(location.href, xiaoeShop),
    visible: () => document.visibilityState === "visible",
    changed: () => render(),
  });
  const s = session.state;

  const parts = createParts({
    call,
    clock: {
      now: () => Date.now(),
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    page: () => recognizePage(location.href, xiaoeShop),
    shown: () => s.open && document.visibilityState === "visible",
    changed: () => render(),
    lost: () => session.lost(),
  });
  const ps = parts.state;
  /** Whether the panel was open at the last drawing: an opening reads the parts again. */
  let wasOpen = false;

  /** Asking before notes the person edited are regenerated over. */
  let confirming = false;
  let shownTab: PanelTab | null = null;
  let position: PanelPosition = DEFAULT_POSITION;
  /** Redraws the seconds waited while a page is being handed over. */
  let stageTimer: ReturnType<typeof setInterval> | undefined;
  /** The video the confirmation was asked about. */
  let confirmingFor: string | null = null;

  // ------------------------------------------------------------------ actions

  function regenerate(): void {
    // The website asks before AI notes replace the person's own edits; so does the panel.
    if (s.notes?.edited && !confirming) {
      confirming = true;
      confirmingFor = s.video?.id ?? null;
      render();
      return;
    }
    confirming = false;
    session.runAction("regenerate_notes");
  }

  function openPage(target: PageTarget, category?: string): void {
    const videoId = s.video?.id;
    const message: BackgroundRequest =
      target === "detail" && videoId !== undefined
        ? { type: "open_page", target, videoId }
        : category !== undefined
          ? { type: "open_page", target, category }
          : { type: "open_page", target };
    call(message).catch((error: unknown) => {
      if (error instanceof StaleExtension) session.lost();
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

  /** The transcript, or the text recognised so far while that is what there is to read. */
  function shownParagraphs() {
    return s.paragraphs ?? s.soFar?.paragraphs ?? null;
  }

  function copyText(): string {
    if (shownTab === "transcript") {
      const shown = shownParagraphs();
      return shown ? transcriptText(shown) : "";
    }
    if (s.video?.notes.state === "generating" && s.video.notesDraft) return s.video.notesDraft;
    return s.notes?.markdown ?? "";
  }

  const actions: ViewActions = {
    connect: () => openPage("connect"),
    manual: () => openPage("options"),
    retryLookup: () => session.retryLookup(),
    retryReads: () => session.retryReads(),
    importPage: () => session.importPage(),
    settings: () => openPage("settings"),
    retry: () => session.runAction("retry"),
    regenerate,
    confirmOverwrite: (go) => {
      confirming = false;
      if (go) session.runAction("regenerate_notes");
      else render();
    },
    reload: () => location.reload(),
    seek,
  };

  // ------------------------------------------------------------------ follow playback

  const follow = createFollow({
    scroller: transcriptPane,
    starts: () => shownParagraphs() ?? [],
    row: (index) => (index < 0 ? null : (transcriptList.children[index] as HTMLElement | null)),
    shown: () =>
      s.open &&
      !s.stale &&
      shownTab === "transcript" &&
      document.visibilityState === "visible" &&
      (shownParagraphs()?.length ?? 0) > 0,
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
  const drawTranscriptFoot = keyed(transcriptFoot);

  /** What is going on while the page is handed over, with the seconds it has taken so far. */
  function stageText(importing: ImportProgress | null): string | null {
    if (!importing || !s.page) return null;
    const seconds = Math.max(0, Math.floor((Date.now() - importing.startedAt) / 1000));
    return importStageText(s.page.platform, importing.stage, seconds);
  }

  function render(): void {
    if (s.stale) {
      // Nothing more to show until the page is reloaded.
      clearInterval(watcher);
      follow.stop();
      launcher.show(null);
      if (!s.open) {
        host.remove();
        return;
      }
    }
    renderLauncher();
    if (s.open !== wasOpen) {
      wasOpen = s.open;
      parts.setOpen(s.open);
    }
    const page = s.page;
    const ticking = s.open && page !== null && s.importing !== null && !s.stale;
    if (ticking && stageTimer === undefined) stageTimer = setInterval(render, 1_000);
    else if (!ticking && stageTimer !== undefined) {
      clearInterval(stageTimer);
      stageTimer = undefined;
    }
    if (!s.open || !page) {
      if (!panel.hidden) follow.stop();
      panel.hidden = true;
      resume.hidden = true;
      shownTab = null;
      confirming = false;
      return;
    }
    const wasHidden = panel.hidden;
    panel.hidden = false;
    if (wasHidden) {
      position = s.prefs.panelPosition ?? DEFAULT_POSITION;
      place(position);
      follow.start();
    }
    renderUpdate();

    // A revoked token shows the way to connect again rather than a stale video.
    const video = s.video !== null && s.problem?.code !== "unauthorized" ? s.video : null;
    if (confirming && confirmingFor !== (video?.id ?? null)) confirming = false;
    // Not known to be unconnected: the row is drawn from the page's own count without waiting.
    const connected = s.tab?.paired !== false && s.problem?.code !== "unauthorized";
    const partCount = ps.list?.parts.length ?? ps.count;
    const inParts = !s.stale && connected && ps.view === "parts" && page.platform === "bilibili";
    copyButton.hidden = video === null || s.stale || inParts;
    detailButton.hidden = video === null || s.stale || inParts;
    progress.hidden = video === null || s.stale || inParts;
    tabs.hidden = video === null || s.stale || inParts;
    single.hidden = (video !== null && !s.stale) || inParts;
    partsPane.hidden = !inParts;
    partsBar.hidden = s.stale || !connected || inParts || partCount === null || partCount < 2;
    if (!partsBar.hidden && partCount !== null) drawPartsBar(partCount);

    if (s.stale) {
      setHeader("Verbatim", "", "plain");
      drawSingle("stale", () => staleView(actions));
      showTab(null);
      return;
    }
    if (inParts) {
      renderParts(video?.title ?? null);
      return;
    }
    const stage = stageText(s.importing);
    if (video === null) {
      setHeader("Verbatim", `${platformNames[page.platform]}视频`, "plain");
      showTab(null);
      const problem = s.problem;
      const error = s.actionError?.action === "import" ? s.actionError.message : null;
      if (s.busy === "import") {
        drawSingle(`import:${page.pageUrl}:${stage}`, () => importView(stage ?? "", null, actions));
      } else if (problem?.transient === "slow") {
        drawSingle("slow", () => slowView(actions));
      } else if (problem) {
        const text = problemText(problem);
        drawSingle(`problem:${text}`, () =>
          problemView(text, problem.code === "unauthorized", actions),
        );
      } else if (s.tab === null) {
        drawSingle("loading", () => loadingView());
      } else if (!s.tab.paired) {
        drawSingle("connect", () => connectView(actions));
      } else {
        drawSingle(`import:${page.pageUrl}::${error}`, () => importView(null, error, actions));
      }
      return;
    }

    const line = statusLine(video);
    const problem = s.problem;
    setHeader(
      video.title,
      problem ? problemText(problem) : line.text,
      problem ? (problem.transient === "slow" ? "busy" : "error") : line.tone,
    );
    drawProgress(JSON.stringify(video.transcript), () => progressBlock(video.transcript));
    progress.hidden = progress.childElementCount === 0;

    const choice = s.tabChoice ?? defaultTab(video, s.notes !== null);
    notesTab.toggleAttribute("data-alert", video.notes.state === "failed");
    // A failure, or a new transcription that did not work out over the text still shown.
    const transcriptAlert =
      video.transcript.state === "failed" ||
      (video.transcript.state === "ready" && video.transcript.retryFailed !== undefined);
    transcriptTab.toggleAttribute("data-alert", transcriptAlert);

    const draft = video.notes.state === "generating" ? video.notesDraft : null;
    const notesError = s.actionError?.action === "regenerate_notes" ? s.actionError.message : null;
    const stuckToBottom =
      draft !== null && notesPane.scrollHeight - notesPane.scrollTop - notesPane.clientHeight < 40;
    drawNotes(
      JSON.stringify([
        video.id,
        video.notes,
        draft,
        s.notes?.revision,
        s.notes?.edited,
        s.notesProblem,
        s.busy,
        notesError,
        confirming,
      ]),
      () =>
        notesView(
          {
            state: video.notes,
            draft,
            notes: s.notes,
            problem: s.notesProblem,
            busy: s.busy,
            error: notesError,
            confirming,
          },
          actions,
        ),
    );
    // While the draft grows, a reader at the bottom stays at the bottom.
    if (stuckToBottom) notesPane.scrollTop = notesPane.scrollHeight;

    const readable = transcriptRevision(video) !== null || video.transcript.state === "ready";
    const speakersPending = video.transcriptInfo?.speakersPending === true;
    const retryError =
      s.actionError?.action === "retry" || s.actionError?.action === "import"
        ? s.actionError.message
        : null;
    // Handing the page over again, over a video that failed.
    const again = s.busy === "import" ? stage : null;
    // The text recognised so far, while there is no transcript on screen to read instead.
    const soFar = s.paragraphs === null ? s.soFar : null;
    const partial = soFar !== null;
    const record = video.transcriptInfo;
    const info = record
      ? {
          backupBecause: record.backupBecause ?? null,
          partialBackup: enginesShared(record.engine),
          gaps: record.gaps ?? [],
          speakersMissing: record.speakersMissing ?? null,
        }
      : null;
    drawTranscriptHead(
      JSON.stringify([
        video.id,
        video.transcript,
        readable,
        s.paragraphs === null,
        s.paragraphs?.length,
        s.transcriptProblem,
        speakersPending,
        s.busy,
        retryError,
        again,
        video.transcribeAgain,
        s.videoRead,
        info,
        partial,
      ]),
      () =>
        transcriptTop(
          {
            state: video.transcript,
            readable,
            transcribeAgain: s.videoRead ? video.transcribeAgain : null,
            paragraphs: s.paragraphs,
            partial,
            problem: s.transcriptProblem,
            speakersPending,
            busy: s.busy,
            stage: again,
            error: retryError,
            info,
          },
          actions,
        ),
    );
    const list = shownParagraphs();
    const which =
      s.paragraphs !== null ? `r${s.shownRevision}` : soFar !== null ? `s${soFar.seq}` : "none";
    const redrawn = drawParagraphs(`${video.id}:${which}`, () =>
      list ? paragraphRows(list, seek) : [],
    );
    if (redrawn) follow.redrawn();
    const finished = video.transcript.state === "ready";
    drawTranscriptFoot(soFar ? `${soFarLine(soFar, finished)}` : "", () =>
      soFar ? soFarFoot(soFar, finished) : [],
    );
    showTab(choice);
  }

  const drawBar = keyed(partsBar);
  const drawPartsPane = keyed(partsPane);

  /** The line under the title on a video in parts: all of them at once, or the list of them. */
  function drawPartsBar(count: number): void {
    const list = ps.list;
    // In the library, and not failed: nothing left to hand over.
    const allIn =
      list?.parts.every(
        (part) => part.video !== null && part.video.transcript.state !== "failed",
      ) === true;
    drawBar(JSON.stringify([count, allIn, ps.importing]), () => [
      h("span", {
        class: "text",
        text: allIn ? `${count} 节都在 Verbatim 里了` : `这个视频共 ${count} 节`,
      }),
      allIn
        ? button("查看选集", () => parts.showParts(), { class: "btn quiet small" })
        : button(`转录全部 ${count} 节`, () => parts.importAll(), {
            class: "btn primary small",
            disabled: ps.importing,
          }),
    ]);
  }

  /** The 选集 view: every part, its state, and the way to each. */
  function renderParts(partTitle: string | null): void {
    const list = ps.list;
    const busy = list !== null && partsDelay(list) === BUSY_MS;
    setHeader(
      list?.title ?? partTitle ?? "B 站视频",
      list ? partsHeadline(list.parts) : ps.importing ? "正在交给 Verbatim…" : "正在读取选集…",
      ps.importing || busy ? "busy" : "plain",
    );
    showTab(null);
    const current = s.page?.platform === "bilibili" ? s.page.p : null;
    drawPartsPane(
      JSON.stringify([
        list,
        [...ps.before],
        ps.importing,
        ps.limitReached,
        ps.importError,
        ps.problem,
        current,
      ]),
      () => partsNodes(current),
    );
  }

  function partsNodes(current: number | null): Node[] {
    const list = ps.list;
    const nodes: Node[] = [];
    if (ps.importError) {
      nodes.push(
        h(
          "div",
          { class: "note", attrs: { "data-tone": "error", role: "alert" } },
          h("span", { class: "text", text: ps.importError }),
          h(
            "span",
            { class: "row" },
            button("再试一次", () => parts.importAll(), { class: "btn" }),
          ),
        ),
      );
    } else if (ps.limitReached && !ps.importing) {
      nodes.push(
        h(
          "div",
          { class: "note", attrs: { "data-tone": "warn" } },
          h("span", { class: "text", text: "排队满了，前面转完再点一次接着交" }),
          h(
            "span",
            { class: "row" },
            button("接着交", () => parts.importAll(), { class: "btn primary" }),
          ),
        ),
      );
    }
    if (ps.problem) nodes.push(h("p", { class: "error-text", text: ps.problem }));
    if (list === null) {
      nodes.push(...loadingView(ps.importing ? "正在交给 Verbatim…" : "正在读取选集…"));
    } else {
      if (partsDelay(list) === BUSY_MS) nodes.push(h("p", { class: "sub", text: "可以关掉页面" }));
      nodes.push(
        h(
          "ol",
          { class: "lessons parts" },
          ...list.parts.map((part) => partRow(part, part.p === current)),
        ),
      );
    }
    const tag = list?.tag ?? null;
    nodes.push(
      h(
        "div",
        { class: "row parts-foot" },
        button("返回这一节", () => parts.showPart(), { class: "btn quiet" }),
        button("在 Verbatim 里看", () => openPage("library", tag ? `#${tag}` : undefined), {
          class: "btn primary",
        }),
      ),
    );
    return nodes;
  }

  function partRow(part: BilibiliPart, current: boolean): HTMLElement {
    const label = partStateLabel(part.video, ps.before.has(part.p));
    const name = splitHashtags(part.title).text || part.title;
    const go = button(
      "",
      () => {
        if (current) {
          parts.showPart();
          return;
        }
        // Only ever to a Bilibili video page: the address comes from the server.
        if (recognizePage(part.pageUrl)?.platform !== "bilibili") return;
        // The page reloads there; its panel opens on that part (`bilibili_landed`).
        const leave = () => {
          location.href = part.pageUrl;
        };
        call({ type: "bilibili_jump", pageUrl: part.pageUrl }).then(leave, leave);
      },
      { class: "part", title: current ? "正在看这一节" : "跳到这一节" },
    );
    go.append(
      h(
        "span",
        { class: "lesson-text" },
        h("span", { class: "lesson-name", text: `P${part.p} ${name}` }),
        part.durationMs === null
          ? null
          : h("span", { class: "lesson-meta", text: formatTimestamp(part.durationMs) }),
      ),
      h("span", { class: "state", text: label.text, attrs: { "data-tone": label.tone } }),
    );
    if (current) go.setAttribute("aria-current", "true");
    return h("li", { class: "lesson" }, go);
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
    const shown = !s.stale && s.newVersion !== null;
    updateBar.hidden = !shown;
    panel.toggleAttribute("data-update", shown);
    if (shown) updateText.textContent = `扩展有新版本 ${s.newVersion}`;
  }

  /**
   * There as soon as the stored preferences say it may be (a read that never leaves this
   * computer), not when the server has answered the lookup: its label follows when that arrives.
   */
  function renderLauncher(): void {
    const shown = !s.stale && s.page !== null && !s.open && s.prefsKnown && s.prefs.launcher;
    launcher.show(
      shown
        ? launcherLabel({ tab: s.tab, problem: s.problem, importing: s.busy === "import" })
        : null,
    );
  }

  for (const [node, choice] of [
    [notesTab, "notes"],
    [transcriptTab, "transcript"],
  ] as const) {
    node.type = "button";
    node.addEventListener(
      "click",
      trusted((event) => {
        // A mouse click leaves focus on the page, so its own keys (space to pause) keep working.
        if (event.detail > 0) node.blur();
        session.pickTab(choice);
      }),
    );
  }

  // ------------------------------------------------------------------ place and drag

  function place(next: PanelPosition): void {
    position = clampPosition(
      next,
      { width: window.innerWidth, height: window.innerHeight },
      panel.offsetWidth || 380,
    );
    panel.style.setProperty("--right", `${position.right}px`);
    panel.style.setProperty("--top", `${position.top}px`);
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
      session.applyPrefs({ ...s.prefs, panelPosition: position });
      call({ type: "prefs_set", prefs: { panelPosition: position } }).catch((error: unknown) => {
        if (error instanceof StaleExtension) session.lost();
      });
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
  });

  const onResize = () => {
    if (s.open && !panel.hidden) place(s.prefs.panelPosition ?? DEFAULT_POSITION);
  };
  window.addEventListener("resize", onResize);

  // ------------------------------------------------------------------ keys

  // Keys pressed in the panel or on the launcher stay there: the page's shortcuts (k, f…) would
  // otherwise fire as well. Space on anything that is not a control is the page's all the same:
  // it pauses or plays the video instead of scrolling the text.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    shadow.addEventListener(type, (event) => {
      if (!event.isTrusted) return;
      event.stopPropagation();
      const key = (event as KeyboardEvent).key;
      if (type === "keydown" && key === "Escape") session.setOpen(false);
      const control = (event.target as Element | null)?.closest?.("button, a, input, select");
      if (key === " " && !control) {
        event.preventDefault();
        if (type === "keydown" && !(event as KeyboardEvent).repeat) togglePlayback();
      }
    });
  }

  /** Whether a key pressed on `target` is being typed into one of the page's own fields. */
  function typing(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
  }

  // Esc collapses the panel wherever the keyboard is, unless the person is typing in the page. The
  // page still gets the key: closing its own overlay with the same press is what one expects.
  const onEscape = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.key !== "Escape" || !s.open || panel.hidden) return;
    if (typing(event.target)) return;
    session.setOpen(false);
  };
  window.addEventListener("keydown", onEscape, true);

  // ------------------------------------------------------------------ page life

  const onVisibility = trusted(() => {
    if (document.visibilityState !== "visible") return;
    session.wake();
    parts.wake();
  });
  const onFocus = trusted(() => {
    session.wake();
    parts.wake();
  });
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onFocus);

  /**
   * Single-page sites switch videos without reloading. The background says so the moment the
   * tab's address changes (`navigated`); this check once a second is the fallback for a worker
   * that was asleep or a change it was not told about.
   */
  const navigated = () => {
    session.navigated();
    parts.navigated();
  };
  const watcher = setInterval(navigated, 1_000);

  function dispose(): void {
    clearInterval(watcher);
    clearInterval(stageTimer);
    follow.stop();
    window.removeEventListener("keydown", onEscape, true);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibility);
  }

  session.start();
  render();
  // Arrived from the 选集 list of this video's previous page: open on this part at once.
  if (s.page?.platform === "bilibili") {
    call({ type: "bilibili_landed" }).then(
      (answer) => {
        if (answer.open) session.setOpen(true);
      },
      () => undefined,
    );
  }

  return {
    toggle(): Result<null> {
      if (!s.page) return { ok: false, message: "这个页面不是支持的视频页面。" };
      session.setOpen(!s.open);
      return { ok: true, value: null };
    },
    open(): Result<null> {
      if (!s.page) return { ok: false, message: "这个页面不是支持的视频页面。" };
      session.setOpen(true);
      return { ok: true, value: null };
    },
    /** The tab's address changed without a reload. */
    navigated,
    /** How far the import the background runs for this page has got. */
    importStage: (pageUrl: string, progress: ImportProgress) =>
      session.importStage(pageUrl, progress),
    /** The account or server changed: whatever was shown belonged to the previous one. */
    reset: () => {
      session.reset();
      parts.reset();
    },
    applyPrefs: (next: Prefs) => session.applyPrefs(next),
    /** A newer copy of this script took over the page: stop everything and leave no UI behind. */
    destroy(): void {
      session.destroy();
      parts.destroy();
      dispose();
      host.remove();
    },
  };
}
