import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { Notes as NotesData, VideoDetail } from "@verbatim/contract";
import { createElement, type FunctionComponent, useSyncExternalStore } from "react";
import { openPage, untyped } from "../../testing/page";

const page = await openPage();
afterAll(page.close);
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import(
  "@tanstack/react-router"
);
const { Notes } = (await import(untyped("./Notes.tsx"))) as {
  Notes: FunctionComponent<{ video: VideoDetail; onSeek: (ms: number) => void }>;
};

// linkedom lays nothing out. What the notes need of a layout: the page itself scrolls, the saved
// notes begin NOTES_TOP down it and are 10px tall for each character; the editor's box shows
// EDITOR.shows of the EDITOR.holds its text takes, and starts unscrolled.
const NOTES_TOP = 300;
const EDITOR = { holds: 2_000, shows: 500 };
const layout = { scrolled: 0, focused: null as Element | null };
const heightOf = (el: Element) => (el.textContent ?? "").length * 10;
const scope = globalThis as unknown as Record<string, unknown>;
const elements = (page.window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement
  .prototype as unknown as Record<string, unknown>;

/** The tab's storage: it outlives a page that is opened again, and starts empty in each test. */
function tabStorage() {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
  scope.sessionStorage = tabStorage();
  layout.scrolled = 0;
  layout.focused = null;
  scope.getComputedStyle = () => ({ overflowY: "visible" });
  scope.scrollBy = ({ top }: { top: number }) => {
    layout.scrolled += top;
  };
  elements.getBoundingClientRect = function (this: HTMLElement) {
    const reading = this.className === "notes-reading";
    return { top: reading ? NOTES_TOP - layout.scrolled : 0, height: reading ? heightOf(this) : 0 };
  };
  Object.assign(elements, {
    scrollTop: 0,
    scrollHeight: EDITOR.holds,
    clientHeight: EDITOR.shows,
    setSelectionRange() {},
    focus(this: Element) {
      layout.focused = this;
    },
  });
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
  delete scope.sessionStorage;
  delete scope.getComputedStyle;
  delete scope.scrollBy;
  for (const name of [
    "getBoundingClientRect",
    "scrollTop",
    "scrollHeight",
    "clientHeight",
    "setSelectionRange",
    "focus",
  ])
    delete elements[name];
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

const DRAFT = [
  "## 第一部分 [00:10 ~ 02:30]",
  "讲了为什么要先把视频变成文字，再谈怎么学。",
  "- 文字可以搜索 [01:05]",
  "- 文字可以引用",
  "## 第二部分 [02:30 ~ 05:00]",
  "接着讲时间戳：每一句都能跳回原视频，草稿写到这里为止。",
].join("\n");
const FINAL = `${DRAFT}\n\n## 小结\n整理后的定稿多了这一段。`;
const OLD = "## 旧版笔记\n这是上一次生成的内容。";

function video(notes: VideoDetail["notes"], draft: string | null, revision = 1): VideoDetail {
  return {
    id: "v1",
    title: "一个视频",
    platform: "upload",
    sourceUrl: null,
    durationMs: 300_000,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcript: { state: "ready" },
    notes,
    coverUrl: null,
    language: "zh",
    transcriptInfo: { origin: "asr", engine: null, segmentCount: 40, revision },
    media: { available: false, expiresAt: null },
    transcribeAgain: false,
    notesDraft: draft,
    notesThinking: null,
  };
}
const writing = (draft: string | null, progress = 50, revision = 1) =>
  video({ state: "generating", progress }, draft, revision);
const ready = video({ state: "ready", edited: false, stale: false }, null);

const saved = (markdown: string, revision: number): NotesData => ({
  markdown,
  revision,
  edited: false,
  model: "test-model",
  stale: false,
  updatedAt: "2026-10-01T00:00:00.000Z",
});

/**
 * The notes endpoint: every request for the notes waits until the test answers it. 重新生成
 * queues a job; a save is taken as it comes.
 */
function notesServer() {
  const waiting: ((notes: NotesData | null) => void)[] = [];
  const sent: string[] = [];
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "PUT") {
      const edit = JSON.parse(String(init?.body)) as { markdown: string; baseRevision: number };
      sent.push(`PUT ${new URL(input, "http://localhost").pathname} on ${edit.baseRevision}`);
      return Promise.resolve(
        Response.json({ ...saved(edit.markdown, edit.baseRevision + 1), edited: true }),
      );
    }
    if (method !== "GET") {
      sent.push(`${method} ${new URL(input, "http://localhost").pathname}`);
      const { id, title, platform, sourceUrl, durationMs, createdAt, transcript, coverUrl } = ready;
      return Promise.resolve(
        Response.json({
          ...{ id, title, platform, sourceUrl, durationMs, createdAt, transcript, coverUrl },
          notes: { state: "queued" },
        }),
      );
    }
    return new Promise<Response>((resolve) => {
      waiting.push((notes) =>
        resolve(
          notes
            ? Response.json(notes)
            : Response.json({ error: { code: "not_found", message: "没有笔记" } }, { status: 404 }),
        ),
      );
    });
  }) as unknown as typeof fetch;
  return {
    /** What the page asked the server to change, as `METHOD /path`. */
    sent,
    /** Answers the oldest request still open; null: there are no notes. */
    async answer(notes: NotesData | null) {
      const next = waiting.shift();
      if (!next) throw new Error("no request for the notes is waiting");
      await page.settle(() => next(notes));
    },
  };
}

/** A text box's own `value`, under the one React puts over it to watch for changes. */
function ownValue(area: HTMLTextAreaElement): PropertyDescriptor | undefined {
  for (let proto = Object.getPrototypeOf(area); proto; proto = Object.getPrototypeOf(proto)) {
    const own = Object.getOwnPropertyDescriptor(proto, "value");
    if (own) return own;
  }
  return undefined;
}

/** What the notes area holds: the draft being written, the saved notes, the words around them. */
type Look = { draft: string | null; saved: string | null; text: string };

async function openNotes(first: VideoDetail) {
  let current = first;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const Host = () =>
    createElement(Notes, {
      video: useSyncExternalStore(subscribe, () => current),
      onSeek: () => {},
    });
  const router = createRouter({
    routeTree: createRootRoute({ component: Host }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const commits: Look[] = [];
  const look = (container: HTMLElement): Look => {
    const draft = container.querySelector(".notes-writing");
    const markdowns = [...container.querySelectorAll(".markdown")];
    return {
      draft: draft?.textContent ?? null,
      saved: markdowns.find((el) => !draft?.contains(el))?.textContent ?? null,
      text: container.textContent ?? "",
    };
  };
  const view = await page.mount(
    createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
    (container) => commits.push(look(container)),
  );
  await page.settle();
  const buttons = (within = "") => [...view.container.querySelectorAll(`${within} button`)];
  const named = (el: Element) => el.getAttribute("aria-label") ?? el.textContent ?? "";
  return {
    container: view.container,
    look: () => look(view.container),
    /** The buttons on the page, by what they are called. */
    buttons: () => buttons().map(named),
    /** A click on the button called `name`; `within`: inside what (a selector). */
    async press(name: string, within = "") {
      const button = buttons(within).find((el) => named(el) === name);
      if (!button) throw new Error(`no button called ${name}`);
      await page.fire(button, "click");
    },
    /** What the question the page has stopped to ask says; null when it asks nothing. */
    asked: () => view.container.querySelector("dialog[open] .dialog-body")?.textContent ?? null,
    /** The editor's text box; null while the notes are not being edited. */
    editor: () => view.container.querySelector("textarea") as HTMLTextAreaElement | null,
    /**
     * The text in the editor; null while the notes are not being edited. (linkedom's text box
     * does not show the text it starts with as its `value`, as a browser's does.)
     */
    editing: () => {
      const area = view.container.querySelector("textarea") as HTMLTextAreaElement | null;
      return area ? area.value || area.defaultValue : null;
    },
    /** Typing: the editor's text becomes `text`. */
    async type(text: string) {
      const area = view.container.querySelector("textarea") as HTMLTextAreaElement;
      // As a keystroke changes it: by the element's own setter, past the one React watches
      // (set through that, React would take the text for its own and report no change).
      const own = ownValue(area);
      if (own?.set) own.set.call(area, text);
      else area.value = text;
      await page.fire(area, "input");
    },
    /** 保存, as the button in the editor's form submits it. */
    async save() {
      await page.fire(view.container.querySelector("form") as Element, "submit");
    },
    /** The page goes away: a reload, the tab thrown out, leaving for another page. */
    close: () => view.unmount(),
    /** Every state the page went through since the last call. */
    since: () => commits.splice(0),
    /** The next answer from the video poll. */
    async poll(next: VideoDetail) {
      await page.settle(() => {
        current = next;
        for (const listener of listeners) listener();
      });
    },
  };
}

test("a finished draft stays whole until the notes arrive, then gives way to them once", async () => {
  const server = notesServer();
  const notes = await openNotes(writing(DRAFT));
  await server.answer(null);
  await wait(1_200);
  const whole = notes.look().draft;
  expect(whole).toContain("草稿写到这里为止");
  notes.since();

  await notes.poll(ready);
  await wait(300);
  const held = notes.since();
  expect(held.length).toBeGreaterThan(0);
  for (const seen of held) {
    expect(seen.draft).toBe(whole);
    expect(seen.saved).toBeNull();
    expect(seen.text).not.toContain("还没有笔记");
    // The progress card stays too, so nothing above the draft moves before the swap.
    expect(seen.text).toContain("正在整理");
  }

  await server.answer(saved(FINAL, 1));
  await wait(100);
  const swapped = notes.since();
  // Each state shows exactly one of the two: never both stacked, never an empty gap.
  for (const seen of swapped) expect([seen.draft, seen.saved].filter(Boolean)).toHaveLength(1);
  expect(notes.look().draft).toBeNull();
  expect(notes.look().saved).toContain("整理后的定稿多了这一段");
});

test("a regeneration that finishes never shows the old notes again", async () => {
  const server = notesServer();
  const notes = await openNotes(writing(DRAFT));
  await server.answer(saved(OLD, 1));
  await wait(1_200);
  const whole = notes.look().draft;
  expect(notes.look().saved).toBeNull();
  notes.since();

  await notes.poll(ready);
  await wait(300);
  await server.answer(saved(FINAL, 2));
  await wait(100);
  for (const seen of notes.since()) {
    expect(seen.text).not.toContain("这是上一次生成的内容");
    expect([whole, null]).toContain(seen.draft);
  }
  expect(notes.look().saved).toContain("整理后的定稿多了这一段");
});

test("notes that fail to load leave the finished draft up, with a way to retry", async () => {
  notesServer();
  const notes = await openNotes(writing(DRAFT));
  await wait(1_200);
  const whole = notes.look().draft;
  // The request made when the page opened is dropped for the one after `ready`; that one fails.
  globalThis.fetch = (() => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch;
  await notes.poll(ready);
  await wait(300);
  expect(notes.look().draft).toBe(whole);
  expect(notes.look().text).toContain("重试");
  expect(notes.look().text).not.toContain("还没有笔记");
  expect(notes.look().text).not.toContain("正在整理");
});

test("a job that starts over says so instead of the draft just vanishing", async () => {
  const server = notesServer();
  const notes = await openNotes(writing(DRAFT, 50, 1));
  await server.answer(null);
  await wait(1_200);
  expect(notes.look().text).not.toContain("从头重写");

  // The transcript gained speakers: the worker dropped the draft and began again.
  await notes.poll(writing(null, 0, 2));
  expect(notes.look().draft).toBeNull();
  expect(notes.look().text).toContain("转录更新了，笔记从头重写");

  await notes.poll(writing("## 重新开始\n这一版按新的转录来写。", 10, 2));
  await wait(1_200);
  expect(notes.look().draft).toContain("这一版按新的转录来写");
  expect(notes.look().text).toContain("转录更新了，笔记从头重写");
});

test("a new draft in place of the old one, with no empty poll between, also reads as starting over", async () => {
  const server = notesServer();
  const notes = await openNotes(writing(DRAFT, 50, 1));
  await server.answer(null);
  await wait(1_200);
  notes.since();

  await notes.poll(writing("## 重新开始\n这一版按新的转录来写。", 10, 1));
  await wait(1_200);
  // The new draft is there whole from the first moment, not typed out from its first character.
  for (const seen of notes.since()) expect(seen.draft).toContain("这一版按新的转录来写");
  expect(notes.look().draft).not.toContain("草稿写到这里为止");
  // The transcript is the same one, so the line does not claim it changed.
  expect(notes.look().text).toContain("笔记从头重写");
  expect(notes.look().text).not.toContain("转录更新了");
});

// ------------------------------------------------- a rewrite nobody asked for on this page

/** A page on which finished notes are being read. */
async function openSaved(notes = saved(OLD, 1)) {
  const server = notesServer();
  const view = await openNotes(ready);
  await server.answer(notes);
  await wait(100);
  return { server, notes: view };
}
const queued = (revision = 1) => video({ state: "queued" }, null, revision);
const readyAt = (revision: number) =>
  video({ state: "ready", edited: false, stale: false }, null, revision);

test("saved notes stay up while a rewrite nobody asked for here is written, then give way in one step", async () => {
  const { server, notes } = await openSaved();
  expect(notes.look().saved).toContain("这是上一次生成的内容");
  notes.since();

  // Speakers arrived: the transcript moved on and the server queued the rewrite by itself.
  await notes.poll(queued(2));
  await notes.poll(writing(null, 0, 2));
  await notes.poll(writing(DRAFT, 50, 2));
  await wait(1_200);
  expect(notes.look().text).toContain("转录更新了，正在重写笔记，写完自动替换");
  expect(notes.buttons()).toContain("编辑");
  expect(notes.buttons()).toContain("复制 Markdown");
  await notes.poll(readyAt(2));
  await wait(300);
  for (const seen of notes.since()) {
    expect(seen.saved).toContain("这是上一次生成的内容");
    expect(seen.draft).toBeNull();
  }

  await server.answer(saved(FINAL, 2));
  await wait(100);
  // The old notes, then the new ones: never the draft, never nothing.
  for (const seen of notes.since()) {
    expect(seen.draft).toBeNull();
    expect(seen.saved).not.toBeNull();
  }
  expect(notes.look().saved).toContain("整理后的定稿多了这一段");
  expect(notes.look().saved).not.toContain("这是上一次生成的内容");
  expect(notes.look().text).not.toContain("正在重写笔记");
});

test("the line over held notes does not claim the transcript changed when it did not", async () => {
  const { notes } = await openSaved();
  await notes.poll(queued(1));
  expect(notes.look().saved).toContain("这是上一次生成的内容");
  expect(notes.look().text).toContain("正在重写笔记，写完自动替换");
  expect(notes.look().text).not.toContain("转录更新了");
});

test("a regeneration pressed on this page is written out in the open, as before", async () => {
  const { server, notes } = await openSaved();
  await notes.press("重新生成");
  await notes.press("重新生成", "dialog");
  expect(server.sent).toEqual(["POST /api/videos/v1/notes/regenerate"]);

  await notes.poll(queued());
  await notes.poll(writing(DRAFT));
  await wait(1_200);
  expect(notes.look().draft).toContain("草稿写到这里为止");
  expect(notes.look().saved).toBeNull();
  expect(notes.look().text).not.toContain("正在重写笔记");
});

test("the reader keeps their place when the rewritten notes take the old ones' place", async () => {
  const { server, notes } = await openSaved();
  const reading = () => notes.container.querySelector(".notes-reading") as HTMLElement;
  // Halfway through the old notes.
  layout.scrolled = NOTES_TOP + heightOf(reading()) / 2;

  await notes.poll(queued(2));
  await notes.poll(writing(DRAFT, 50, 2));
  await notes.poll(readyAt(2));
  await server.answer(saved(FINAL, 2));
  await wait(100);
  expect(notes.look().saved).toContain("整理后的定稿多了这一段");
  // Halfway through the new ones, which are several times as long.
  expect((layout.scrolled - NOTES_TOP) / heightOf(reading())).toBeCloseTo(0.5, 2);
});

// ------------------------------------------------------------------------- 重新生成

test("重新生成 asks first, and says what is lost: the notes as they are, or the person's own edits", async () => {
  const { server, notes } = await openSaved();
  await notes.press("重新生成");
  expect(server.sent).toEqual([]);
  expect(notes.asked()).toBe("会用新生成的版本替换现在的笔记，旧版本不保留。");
  await notes.press("取消", "dialog");
  expect(notes.asked()).toBeNull();
  expect(server.sent).toEqual([]);

  const edited = await openSaved({ ...saved(OLD, 1), edited: true });
  await edited.notes.press("重新生成");
  expect(edited.notes.asked()).toBe("你改过这份笔记。重新生成会用 AI 的新版本覆盖你的修改。");
  await edited.notes.press("覆盖并重新生成", "dialog");
  expect(edited.server.sent).toEqual(["POST /api/videos/v1/notes/regenerate"]);
});

// ------------------------------------------------------------------------- an unsaved edit

const MINE = `${OLD}\n\n我改了十分钟的一段。`;
const RESTORED = "这是上次没保存的修改，已经恢复。";

/** A page left with an edit that was never saved. */
async function leaveUnsaved() {
  const { notes } = await openSaved();
  await notes.press("编辑");
  await notes.type(MINE);
  await notes.close();
}

test("an edit that was not saved is back in the editor when the page is opened again, and says so", async () => {
  await leaveUnsaved();
  const { server, notes } = await openSaved();
  expect(notes.editing()).toBe(MINE);
  expect(notes.look().text).toContain(RESTORED);
  expect(server.sent).toEqual([]);

  // Saved on the notes it was made on; after that there is nothing left to bring back.
  await notes.save();
  await wait(100);
  expect(server.sent).toEqual(["PUT /api/videos/v1/notes on 1"]);
  await notes.close();
  expect((await openSaved()).notes.editing()).toBeNull();
});

test("a restored edit that is given up is gone for good", async () => {
  await leaveUnsaved();
  const { notes } = await openSaved();
  await notes.press("放弃");
  // It asks, as 取消 does over any unsaved edit.
  expect(notes.editing()).toBe(MINE);
  await notes.press("放弃", "dialog");
  expect(notes.editing()).toBeNull();
  expect(notes.look().saved).toContain("这是上一次生成的内容");
  await notes.close();
  expect((await openSaved()).notes.editing()).toBeNull();
});

test("an edit made on notes that have since changed is not put over them: the editor opens on the question", async () => {
  await leaveUnsaved();
  const { server, notes } = await openSaved(saved(FINAL, 2));
  expect(notes.editing()).toBe(MINE);
  expect(notes.look().text).toContain("笔记在别处有了新版本");
  expect(notes.look().text).toContain("用我的版本覆盖");
  expect(notes.look().text).not.toContain(RESTORED);
  expect(server.sent).toEqual([]);
});

// ------------------------------------------------------------------------- the editor

/** How far through the saved notes the top of what shows is, 0–1. */
const through = (notes: { container: HTMLElement }) =>
  (layout.scrolled - NOTES_TOP) /
  heightOf(notes.container.querySelector(".notes-reading") as Element);

test("编辑 opens with the cursor in the editor at the part being read, and leaving it returns there", async () => {
  const { notes } = await openSaved(saved(FINAL, 1));
  const length = heightOf(notes.container.querySelector(".notes-reading") as Element);
  layout.scrolled = NOTES_TOP + 0.4 * length;

  await notes.press("编辑");
  expect(layout.focused).toBe(notes.editor());
  expect(notes.editor()?.scrollTop).toBeCloseTo(0.4 * (EDITOR.holds - EDITOR.shows), 0);
  // The editor is far shorter than the notes: the browser pulls the page up to it.
  layout.scrolled = 120;

  await notes.press("取消");
  expect(notes.editing()).toBeNull();
  expect(through(notes)).toBeCloseTo(0.4, 2);
});

test("after scrolling in the editor, the notes come back at the part it was scrolled to", async () => {
  const { notes } = await openSaved(saved(FINAL, 1));
  await notes.press("编辑");
  const area = notes.editor() as HTMLTextAreaElement;
  area.scrollTop = 0.8 * (EDITOR.holds - EDITOR.shows);
  await notes.type(`${FINAL}\n改了靠后的一个错字。`);

  await notes.save();
  await wait(100);
  expect(notes.editing()).toBeNull();
  expect(through(notes)).toBeCloseTo(0.8, 2);
});

test("an edit the page brought back by itself does not take the focus", async () => {
  await leaveUnsaved();
  layout.focused = null;
  const { notes } = await openSaved();
  expect(notes.editing()).toBe(MINE);
  expect(layout.focused).toBeNull();
});

test("⌘S or Ctrl+S in the editor saves the notes instead of the web page", async () => {
  const { server, notes } = await openSaved();
  await notes.press("编辑");
  await notes.type(MINE);
  const area = notes.editor() as HTMLTextAreaElement;

  const plain = await page.fire(area, "keydown", { key: "s" });
  expect(plain.defaultPrevented).toBe(false);
  expect(server.sent).toEqual([]);

  const pressed = await page.fire(area, "keydown", { key: "s", metaKey: true });
  await wait(100);
  expect(pressed.defaultPrevented).toBe(true);
  expect(server.sent).toEqual(["PUT /api/videos/v1/notes on 1"]);
  expect(notes.editing()).toBeNull();

  // With nothing changed there is nothing to save, and still no browser dialog.
  await notes.press("编辑");
  const idle = await page.fire(notes.editor() as Element, "keydown", { key: "S", ctrlKey: true });
  await wait(100);
  expect(idle.defaultPrevented).toBe(true);
  expect(server.sent).toHaveLength(1);
});

test("an editor closed without a change leaves nothing to bring back", async () => {
  const { notes } = await openSaved();
  await notes.press("编辑");
  await notes.type(MINE);
  await notes.type(OLD);
  await notes.close();
  expect((await openSaved()).notes.editing()).toBeNull();
});
