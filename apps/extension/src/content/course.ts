import { formatTimestamp } from "@verbatim/core";
import type { Result } from "../lib/api";
import {
  courseLauncherLabel,
  keepPageOpen,
  lessonStateLabel,
  runEndText,
  runProgressText,
} from "../lib/labels";
import type { BackgroundRequest, BackgroundResponse, PageTarget } from "../lib/messages";
import { DEFAULT_PREFS, type Prefs } from "../lib/prefs";
import {
  type CourseLesson,
  type CourseSession,
  type CourseSource,
  createCourseSession,
  type GroupSlot,
} from "./course-session";
import { button, h, trusted } from "./dom";
import { createLauncher } from "./launcher";
import { call, Dropped, NoAnswer, readPrefs, StaleExtension } from "./link";
import { clampPosition, DEFAULT_POSITION } from "./model";
import { css } from "./styles";

const HOST_TAG = "verbatim-ui";
/** Asks the background; failures come back as a `Result` the course logic understands. */
export type Ask = <M extends BackgroundRequest>(
  message: M,
) => Promise<BackgroundResponse[M["type"]] | { ok: false; message: string }>;

/** What differs between the course sites the panel serves. */
export type CourseSite<L extends CourseLesson> = {
  /** 「学丞」, 「小鹅通」. */
  name: string;
  /** Which course the address shows, as a key that changes when the course does; null off one. */
  identify: (href: string) => string | null;
  /** The course's logic, for the course `key` names, talking to Verbatim through `ask`. */
  source: (key: string, ask: Ask) => CourseSource<L>;
  /** The button on each group: 学丞's groups are courses of their own, 小鹅通's are chapters. */
  groupAction: string;
  /** A button above the groups that sends every one of them; null for none. */
  wholeAction: string | null;
  /**
   * A few words for the launcher about the course `key` names (「2 门课」), read before the panel
   * is opened; null to say nothing. Only a 圈子 has any.
   */
  launcherNote?: (key: string) => Promise<string | null>;
};

/**
 * Verbatim on a course page: the launcher, and a panel listing the course's groups (学丞's
 * sub-courses, a 小鹅通 course's chapters) with a button to send each, and, once opened, each
 * lesson with 「转录这节」. The course logic lives in `course-session.ts` and the site's
 * `CourseSource`; this file draws and takes clicks.
 */
export function createCourseUi<L extends CourseLesson>(
  site: CourseSite<L>,
  /** The way to the background; tests pass their own. */
  link: { call: typeof call; readPrefs: typeof readPrefs } = { call, readPrefs },
) {
  for (const old of document.querySelectorAll(`${HOST_TAG}, verbatim-panel`)) old.remove();

  const host = document.createElement(HOST_TAG);
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = css;
  const launcher = createLauncher(() => setOpen(true));

  const title = h("div", { class: "title" });
  const status = h("div", { class: "status" });
  const libraryButton = button("视频库", () => openPage("library"), {
    class: "tool",
    title: "打开 Verbatim 视频库",
  });
  const closeButton = button("×", () => setOpen(false), { class: "tool close", title: "收起" });
  closeButton.setAttribute("aria-label", "收起");
  const head = h(
    "header",
    { class: "head" },
    title,
    h("div", { class: "tools" }, libraryButton, closeButton),
    status,
  );
  const runBox = h("div");
  const list = h("div", { class: "courses" });
  const body = h("div", { class: "view" }, runBox, list);
  const updateText = h("span");
  const updateBar = h(
    "p",
    { class: "update" },
    updateText,
    " · ",
    button("去更新", () => openPage("connect"), { class: "update-link" }),
  );
  updateBar.hidden = true;
  const panel = h(
    "section",
    { class: "panel", attrs: { "aria-label": "Verbatim" } },
    head,
    body,
    updateBar,
  );
  panel.hidden = true;
  shadow.append(style, launcher.node, panel);
  document.documentElement.append(host);

  // ------------------------------------------------------------------ state

  let courseKey: string | null = site.identify(location.href);
  /** What `site.launcherNote` said about `courseKey`. */
  let note: string | null = null;
  let open = false;
  let stale = false;
  let prefs: Prefs = DEFAULT_PREFS;
  let prefsKnown = false;
  /** From the background: whether the extension is connected; null until asked. */
  let paired: boolean | null = null;
  let newVersion: string | null = null;
  /** Asking the background whether the extension is connected failed: why. */
  let connectionProblem: string | null = null;
  // Made once `ask` and `newSession` below exist: the session's source talks through `ask`.
  let session: CourseSession<L> | null = null;

  function lost(): void {
    stale = true;
    session?.dispose();
    render();
  }

  /** A request to the background, its failures as a `Result` the course logic understands. */
  const ask: Ask = async (message) => {
    try {
      return await link.call(message);
    } catch (error) {
      if (error instanceof StaleExtension) {
        lost();
        return { ok: false, message: "扩展刚更新过，请刷新页面再试。" };
      }
      if (error instanceof NoAnswer || error instanceof Dropped) {
        return { ok: false, message: "没等到回音，请再点一次。" };
      }
      return { ok: false, message: "扩展出错了，请刷新页面再试。" };
    }
  };

  function newSession(key: string): CourseSession<L> {
    return createCourseSession<L>({ source: site.source(key, ask), changed: () => render() });
  }
  session = courseKey ? newSession(courseKey) : null;

  function readNote(): void {
    const key = courseKey;
    note = null;
    if (key === null || !site.launcherNote) return;
    site.launcherNote(key).then(
      (said) => {
        if (courseKey !== key) return;
        note = said;
        render();
      },
      () => undefined,
    );
  }

  async function refreshConnection(): Promise<void> {
    const state = await ask({ type: "page_state" });
    if (!("serverOrigin" in state)) {
      connectionProblem = paired === null ? state.message : null;
      render();
      return;
    }
    connectionProblem = null;
    paired = state.paired;
    newVersion = state.newVersion;
    render();
    if (paired) void session?.load();
  }

  function setOpen(next: boolean): void {
    if (stale && next) return;
    open = next;
    render();
    if (open) void refreshConnection();
  }

  function openPage(target: PageTarget, category?: string): void {
    const message: BackgroundRequest =
      category === undefined
        ? { type: "open_page", target }
        : { type: "open_page", target, category };
    link.call(message).catch((error: unknown) => {
      if (error instanceof StaleExtension) lost();
    });
  }

  /** The page moved to another course, or off course pages, without a reload. */
  function navigated(): void {
    const next = site.identify(location.href);
    if (next === courseKey) return;
    session?.dispose();
    courseKey = next;
    session = next ? newSession(next) : null;
    if (!session) open = false;
    readNote();
    render();
    if (open && paired) void session?.load();
  }

  // ------------------------------------------------------------------ drawing

  function keyed(container: HTMLElement) {
    let last: string | null = null;
    return (key: string, build: () => Node[]) => {
      if (key === last) return;
      last = key;
      container.replaceChildren(...build());
    };
  }
  const drawRun = keyed(runBox);
  const drawList = keyed(list);

  function render(): void {
    const shownLauncher = !stale && session !== null && !open && prefsKnown && prefs.launcher;
    launcher.show(shownLauncher ? courseLauncherLabel(session?.state.run ?? null, note) : null);
    if (!open || !session) {
      panel.hidden = true;
      if (stale) host.remove();
      return;
    }
    if (panel.hidden) {
      panel.hidden = false;
      place();
    }
    const shownUpdate = !stale && newVersion !== null;
    updateBar.hidden = !shownUpdate;
    if (shownUpdate) updateText.textContent = `扩展有新版本 ${newVersion}`;

    const s = session.state;
    title.textContent = s.overview?.title || `${site.name}课程`;
    title.title = title.textContent;
    const run = s.run;
    const working = run !== null && run.phase !== "ended";
    status.textContent =
      working && run.progress ? runProgressText(run.progress) : `${site.name}课程`;
    status.dataset.tone = working ? "busy" : "plain";

    if (stale) {
      drawRun("stale", () => []);
      drawList("stale", () => [
        empty(
          "扩展刚更新过",
          "刷新页面后继续使用。",
          button("刷新页面", () => location.reload(), { class: "btn primary" }),
        ),
      ]);
      return;
    }
    if (paired === false) {
      drawRun("connect", () => []);
      drawList("connect", () => [
        empty(
          "还没连接 Verbatim",
          null,
          h(
            "div",
            { class: "row" },
            button("去连接", () => openPage("connect"), { class: "btn primary" }),
            button("手动填写", () => openPage("options"), { class: "btn quiet" }),
          ),
        ),
      ]);
      return;
    }
    if (!s.overview) {
      drawRun("book", () => []);
      const problem = s.problem?.message ?? connectionProblem;
      drawList(`book:${problem}:${paired}`, () =>
        problem
          ? [
              empty(
                null,
                null,
                h("p", { class: "error-text", text: problem }),
                button("重试", () => (paired ? void session?.load() : void refreshConnection()), {
                  class: "btn",
                }),
              ),
            ]
          : [empty(null, "正在读取课程…")],
      );
      return;
    }

    drawRun(JSON.stringify(run), () => runNodes(session as CourseSession<L>));
    const memory = [...s.memory].map(([id, m]) => [id, m.state]);
    const slots = [...s.slots.values()].map((slot) => [
      slot.id,
      slot.open,
      slot.lessons?.length ?? null,
    ]);
    const key = [courseKey, memory, slots, session.sending(), run?.phase, run?.groupId];
    drawList(JSON.stringify(key), () => listNodes(session as CourseSession<L>));
  }

  function empty(lead: string | null, text: string | null, ...extra: Node[]): HTMLElement {
    return h(
      "div",
      { class: "empty" },
      lead === null ? null : h("p", { class: "lead", text: lead }),
      text === null ? null : h("p", { text }),
      ...extra,
    );
  }

  function runNodes(current: CourseSession<L>): Node[] {
    const run = current.state.run;
    if (!run) return [];
    const slot =
      run.groupId === null
        ? [...current.state.slots.values()][0]
        : current.state.slots.get(run.groupId);
    const name = run.groupId === null ? (current.state.overview?.title ?? "") : (slot?.name ?? "");
    if (run.phase !== "ended") {
      const progress = run.progress;
      const fill = h("i");
      const bar = h("div", { class: "bar", attrs: { "aria-hidden": "true" } }, fill);
      if (progress && progress.total > 0) {
        fill.style.width = `${Math.round((progress.done / progress.total) * 100)}%`;
      } else {
        bar.dataset.indeterminate = "";
      }
      const what =
        run.phase === "listing"
          ? `正在读取「${name}」的课程目录…`
          : progress
            ? runProgressText(progress)
            : "";
      return [
        h(
          "div",
          { class: "note run", attrs: { "data-tone": "info", role: "status" } },
          h(
            "span",
            { class: "text" },
            what,
            run.mode === "send"
              ? h("span", {
                  class: "detail",
                  // The lessons still to go: the estimate shrinks as they are sent.
                  text: keepPageOpen(progress ? progress.total - progress.done : 0),
                })
              : null,
            bar,
          ),
          h(
            "span",
            { class: "row" },
            button(run.stopping ? "正在停下…" : "停止", () => current.stop(), {
              class: "btn",
              disabled: run.stopping,
            }),
          ),
        ),
      ];
    }
    const said = run.end ? runEndText(run.progress, run.end, run.lessonId !== null) : null;
    if (!said) return [];
    const library =
      run.mode === "send" && (run.progress?.sent ?? 0) + (run.progress?.skipped ?? 0) > 0
        ? button(
            "在 Verbatim 里看",
            () => openPage("library", slot?.tag ? `#${slot.tag}` : undefined),
            { class: "btn primary" },
          )
        : null;
    const connect =
      run.end?.kind === "verbatim" && run.end.unauthorized
        ? button("重新连接", () => openPage("connect"), { class: "btn primary" })
        : null;
    return [
      h(
        "div",
        {
          class: "note",
          attrs: { "data-tone": said.tone, ...(said.tone === "error" ? { role: "alert" } : {}) },
        },
        h(
          "span",
          { class: "text" },
          said.text,
          said.detail ? h("span", { class: "detail", text: said.detail }) : null,
        ),
        library || connect ? h("span", { class: "row" }, library, connect) : null,
      ),
    ];
  }

  function listNodes(current: CourseSession<L>): Node[] {
    const s = current.state;
    const overview = s.overview;
    if (!overview) return [];
    const nodes: Node[] = [];
    if (overview.note) nodes.push(h("p", { class: "sub", text: overview.note }));
    if (s.slots.size === 0) nodes.push(empty(null, overview.empty ?? "这门课里没有找到视频。"));
    const sending = current.sending();
    const single = s.slots.size === 1;
    const groupAction = overview.actions?.group ?? site.groupAction;
    const wholeAction = overview.actions ? overview.actions.whole : site.wholeAction;
    if (wholeAction && s.slots.size > 0) {
      const count = [...s.slots.values()].reduce((n, slot) => n + (slot.lessons?.length ?? 0), 0);
      nodes.push(
        h(
          "div",
          { class: "course-head" },
          h(
            "div",
            { class: "course-title" },
            h("div", { class: "course-meta", text: count > 0 ? `共 ${count} 节视频` : "" }),
          ),
          button(wholeAction, () => current.sendAll(), {
            class: "btn primary small",
            disabled: sending,
          }),
        ),
      );
    }
    for (const slot of s.slots.values()) {
      const id = slot.id;
      const run = s.run;
      const listing = run?.groupId === id && run.phase === "listing";
      const toggle = button(slot.open ? "收起" : "展开", () => current.toggle(id), {
        class: "btn quiet",
        title: slot.open ? "收起课节" : "列出每一节",
      });
      toggle.setAttribute("aria-expanded", String(slot.open));
      // With a button for the whole course, a course of one group needs no second one.
      const groupButton =
        wholeAction && single
          ? null
          : button(groupAction, () => current.sendGroup(id), {
              class: wholeAction ? "btn quiet small" : "btn primary small",
              disabled: sending,
            });
      const section = h(
        "div",
        { class: "course" },
        h(
          "div",
          { class: "course-head" },
          h(
            "div",
            { class: "course-title" },
            h("div", { class: "course-name", text: slot.name }),
            h("div", { class: "course-meta", text: slot.meta }),
          ),
          h("div", { class: "row" }, toggle, groupButton),
        ),
      );
      if (slot.open) {
        if (!slot.lessons) {
          section.append(
            h("p", {
              class: "sub lessons-note",
              text: listing ? "正在读取课程目录…" : "等前面的做完再列出。",
            }),
          );
        } else if (slot.lessons.length === 0) {
          section.append(h("p", { class: "sub lessons-note", text: "这里没有课节视频。" }));
        } else {
          section.append(
            h(
              "ol",
              { class: "lessons" },
              ...slot.lessons.map((lesson) => lessonRow(current, id, lesson, sending)),
            ),
          );
        }
      }
      nodes.push(section);
    }
    return nodes;
  }

  function lessonRow(
    current: CourseSession<L>,
    groupId: string,
    lesson: L,
    sending: boolean,
  ): HTMLElement {
    const known = current.state.memory.get(lesson.id);
    const state = known?.state ?? "unknown";
    const label = lessonStateLabel(state);
    const done = state === "in_library" || state === "sent" || state === "unsupported";
    const meta = [
      lesson.trail.join(" · "),
      lesson.durationMs === undefined ? "" : formatTimestamp(lesson.durationMs),
    ]
      .filter(Boolean)
      .join(" · ");
    return h(
      "li",
      { class: "lesson" },
      h(
        "div",
        { class: "lesson-text" },
        h("div", { class: "lesson-name", text: lesson.name }),
        meta ? h("div", { class: "lesson-meta", text: meta }) : null,
      ),
      h(
        "div",
        { class: "lesson-side" },
        label
          ? h("span", {
              class: "state",
              text: label.text,
              attrs: {
                "data-tone": label.tone,
                ...(known?.reason ? { title: known.reason } : {}),
              },
            })
          : null,
        done
          ? null
          : button("转录这节", () => current.sendLesson(groupId, lesson.id), {
              class: "btn quiet small",
              disabled: sending,
            }),
      ),
    );
  }

  function place(): void {
    const position = clampPosition(
      prefs.panelPosition ?? DEFAULT_POSITION,
      { width: window.innerWidth, height: window.innerHeight },
      panel.offsetWidth || 380,
    );
    panel.style.setProperty("--right", `${position.right}px`);
    panel.style.setProperty("--top", `${position.top}px`);
  }

  // ------------------------------------------------------------------ keys and page life

  // Keys pressed in the panel stay there: the page's own shortcuts would fire as well.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    shadow.addEventListener(type, (event) => {
      if (!event.isTrusted) return;
      event.stopPropagation();
      if (type === "keydown" && (event as KeyboardEvent).key === "Escape") setOpen(false);
    });
  }
  const onFocus = trusted(() => {
    if (open) void refreshConnection();
  });
  window.addEventListener("focus", onFocus);
  const watcher = setInterval(navigated, 1_000);

  // No answer: the defaults will do. Waiting for them for good would never show the launcher.
  readNote();
  link.readPrefs().then((stored) => {
    prefs = stored;
    prefsKnown = true;
    render();
  }, lost);
  render();

  return {
    toggle(): Result<null> {
      if (!session) return { ok: false, message: `这个页面不是${site.name}的课程页面。` };
      setOpen(!open);
      return { ok: true, value: null };
    },
    open(): Result<null> {
      if (!session) return { ok: false, message: `这个页面不是${site.name}的课程页面。` };
      setOpen(true);
      return { ok: true, value: null };
    },
    navigated,
    importStage: () => undefined,
    /**
     * The account or server changed: what was found out belonged to the previous one. The panel
     * closes, except when it was saying "connect first" (not connected, or a send the server
     * refused the token for) — that is what the person went to do in another tab — and then it
     * stays open and reads the course again. A send is not started again unasked: one click does it.
     */
    reset(): void {
      const end = session?.state.run?.end;
      const refused = end?.kind === "verbatim" && end.unauthorized;
      const carryOn = open && !stale && (paired === false || refused);
      session?.dispose();
      session = courseKey ? newSession(courseKey) : null;
      paired = null;
      connectionProblem = null;
      open = carryOn && session !== null;
      render();
      if (open) void refreshConnection();
    },
    applyPrefs(next: Prefs): void {
      prefs = next;
      prefsKnown = true;
      render();
    },
    destroy(): void {
      session?.dispose();
      clearInterval(watcher);
      window.removeEventListener("focus", onFocus);
      host.remove();
    },
  };
}
