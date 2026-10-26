import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { Notes as NotesData, VideoDetail } from "@verbatim/contract";
import { createElement, Fragment, type FunctionComponent, type ReactNode } from "react";
import { openPage, untyped } from "../../testing/page";

const page = await openPage();
afterAll(page.close);
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } =
  await import("@tanstack/react-router");
const { DetailBar, VideoHeading } = (await import(untyped("./DetailHeader.tsx"))) as {
  DetailBar: FunctionComponent<{ video: VideoDetail }>;
  VideoHeading: FunctionComponent<{ video: VideoDetail }>;
};
const { Notes } = (await import(untyped("./Notes.tsx"))) as {
  Notes: FunctionComponent<{ video: VideoDetail; onSeek: (ms: number) => void }>;
};
const { TopBar } = (await import(untyped("../../components/TopBar.tsx"))) as {
  TopBar: FunctionComponent<{
    me: undefined;
    onSignOut: () => void;
    children?: ReactNode;
  }>;
};

const SAVED: NotesData = {
  markdown: "## 旧版笔记\n这是上一次生成的内容。",
  revision: 1,
  edited: false,
  model: "test-model",
  stale: false,
  updatedAt: "2026-10-01T00:00:00.000Z",
};
const VIDEO: VideoDetail = {
  id: "v1",
  title: "一个视频",
  platform: "upload",
  sourceUrl: null,
  durationMs: 300_000,
  createdAt: "2026-10-01T00:00:00.000Z",
  transcript: { state: "ready" },
  notes: { state: "ready", edited: false, stale: false },
  coverUrl: null,
  language: "zh",
  transcriptInfo: { origin: "asr", engine: null, segmentCount: 40, revision: 1 },
  media: { available: false, expiresAt: null },
  transcribeAgain: false,
  notesDraft: null,
  notesThinking: null,
};

/** The tab's storage: starts empty in each test. */
function tabStorage() {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
}

const scope = globalThis as unknown as Record<string, unknown>;
const elements = (page.window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement
  .prototype as unknown as Record<string, unknown>;
const realFetch = globalThis.fetch;
let deleted: string[] = [];
beforeEach(() => {
  jest.useFakeTimers();
  scope.sessionStorage = tabStorage();
  scope.getComputedStyle = () => ({ overflowY: "visible" });
  elements.getBoundingClientRect = () => ({ top: 0, height: 0 });
  Object.assign(elements, { setSelectionRange() {}, focus() {} });
  deleted = [];
  // The server: the notes are there, every DELETE succeeds and is noted.
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = new URL(String(url), "http://localhost").pathname;
    if (init?.method === "DELETE") {
      deleted.push(path);
      return new Response(null, { status: 204 });
    }
    if (path === "/api/videos/v1/notes") return Response.json(SAVED);
    return Response.json({ items: [], nextCursor: null });
  }) as unknown as typeof fetch;
});
afterEach(async () => {
  // Nothing left for the next test: every undo window closes, every toast goes.
  await wait(20_000);
  jest.useRealTimers();
  globalThis.fetch = realFetch;
  delete scope.sessionStorage;
  delete scope.getComputedStyle;
  for (const name of ["getBoundingClientRect", "setSelectionRange", "focus"]) delete elements[name];
});
const wait = (ms: number) => page.elapse(ms, (step) => jest.advanceTimersByTime(step));

/** A text box's own `value`, under the one React puts over it to watch for changes. */
function ownValue(area: HTMLTextAreaElement): PropertyDescriptor | undefined {
  for (let proto = Object.getPrototypeOf(area); proto; proto = Object.getPrototypeOf(proto)) {
    const own = Object.getOwnPropertyDescriptor(proto, "value");
    if (own) return own;
  }
  return undefined;
}

/** The video's page, from the library: the top bar with its buttons, and the notes below. */
async function openVideoPage() {
  const root = createRootRoute({
    component: () =>
      createElement(
        TopBar,
        { me: undefined, onSignOut: () => {} },
        createElement(
          Fragment,
          null,
          createElement(DetailBar, { video: VIDEO }),
          createElement(Notes, { video: VIDEO, onSeek: () => {} }),
        ),
      ),
  });
  const library = createRoute({ getParentRoute: () => root, path: "/" });
  const video = createRoute({ getParentRoute: () => root, path: "/videos/$id" });
  const router = createRouter({
    routeTree: root.addChildren([library, video]),
    history: createMemoryHistory({ initialEntries: ["/", "/videos/v1"], initialIndex: 1 }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = await page.mount(
    createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
  );
  await wait(100);
  const buttons = (within = "") => [...view.container.querySelectorAll(`${within} button`)];
  const named = (el: Element) => el.getAttribute("aria-label") ?? el.textContent ?? "";
  const press = async (name: string, within = "") => {
    const button = buttons(within).find((el) => named(el) === name);
    if (!button) throw new Error(`no button called ${name}`);
    await page.fire(button, "click");
  };
  return {
    press,
    /** Where the page is. */
    at: () => router.state.location.pathname,
    /** What the open question says; null when the page asks nothing. */
    asked: () => view.container.querySelector("dialog[open] .dialog-body")?.textContent ?? null,
    /** The question's title, for telling the notes' own question from the delete's. */
    askedTitle: () =>
      view.container.querySelector("dialog[open] .dialog-title")?.textContent ?? null,
    /** The editor's text; null while the notes are not being edited. */
    editing: () => {
      const area = view.container.querySelector("textarea") as HTMLTextAreaElement | null;
      return area ? area.value || area.defaultValue : null;
    },
    /** 删除视频, the button in the top bar. */
    async pressDelete() {
      const button = view.container.querySelector(".tb-delete");
      if (!button) throw new Error("no delete button in the top bar");
      await page.fire(button, "click");
    },
    async type(text: string) {
      const area = view.container.querySelector("textarea") as HTMLTextAreaElement;
      // As a keystroke changes it: by the element's own setter, past the one React watches.
      const own = ownValue(area);
      if (own?.set) own.set.call(area, text);
      else area.value = text;
      await page.fire(area, "input");
    },
  };
}

test("deleting from the top bar while the notes have an edit not saved asks first, and nothing is deleted until the answer is yes", async () => {
  const video = await openVideoPage();
  await video.press("编辑");
  await video.type("我改过的笔记");

  await video.pressDelete();
  expect(video.asked()).toBe("笔记里没保存的修改会一起丢掉。");
  await wait(10_000);
  expect(deleted).toEqual([]);
  expect(video.at()).toBe("/videos/v1");

  // No: the page and the edit are as they were, and nothing is deleted later either.
  await video.press("取消", "dialog");
  expect(video.asked()).toBeNull();
  expect(video.editing()).toBe("我改过的笔记");
  await wait(10_000);
  expect(deleted).toEqual([]);

  // Yes: out to the library at once, without the notes asking whether to leave.
  await video.pressDelete();
  await video.press("删除", "dialog");
  expect(video.at()).toBe("/");
  expect(video.askedTitle()).toBeNull();
  expect(deleted).toEqual([]);
  await wait(7_000);
  expect(deleted).toEqual(["/api/videos/v1"]);
});

test("with nothing unsaved in the notes, deleting asks nothing", async () => {
  const video = await openVideoPage();
  await video.pressDelete();
  expect(video.asked()).toBeNull();
  expect(video.at()).toBe("/");
  await wait(7_000);
  expect(deleted).toEqual(["/api/videos/v1"]);
});

test("an editor opened and left as it was is nothing to lose", async () => {
  const video = await openVideoPage();
  await video.press("编辑");
  await video.pressDelete();
  expect(video.asked()).toBeNull();
  expect(video.at()).toBe("/");
});

/** An edit kept in this tab's storage, as the notes keep one that is not saved. */
const keepEdit = (markdown: string) =>
  (scope.sessionStorage as ReturnType<typeof tabStorage>).setItem(
    "verbatim:notes-draft:v1",
    JSON.stringify({ text: markdown, baseRevision: 1 }),
  );

test("an edit brought back after a reload is as unsaved as one just typed", async () => {
  keepEdit("上次没保存的修改");
  const video = await openVideoPage();
  expect(video.editing()).toBe("上次没保存的修改");
  await video.pressDelete();
  expect(video.asked()).toBe("笔记里没保存的修改会一起丢掉。");
  expect(video.at()).toBe("/videos/v1");
});

test("a kept edit that is the saved notes by now is nothing to lose", async () => {
  keepEdit(SAVED.markdown);
  const video = await openVideoPage();
  await video.pressDelete();
  expect(video.asked()).toBeNull();
  expect(video.at()).toBe("/");
});

test("Enter that only picks a candidate of a Chinese input method does not save the new title", async () => {
  const renamed: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") return Response.json({});
    const { title } = JSON.parse(String(init.body)) as { title: string };
    renamed.push(title);
    return Response.json({ ...VIDEO, title });
  }) as unknown as typeof fetch;
  // linkedom's text box has no `form` and its form no requestSubmit, and nothing here measures
  // the heading.
  elements.requestSubmit = function (this: HTMLFormElement) {
    const { Event: DomEvent } = page.window as unknown as { Event: typeof Event };
    this.dispatchEvent(new DomEvent("submit", { bubbles: true, cancelable: true }));
  };
  scope.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  try {
    const client = new QueryClient();
    const view = await page.mount(
      createElement(QueryClientProvider, { client }, createElement(VideoHeading, { video: VIDEO })),
    );
    await page.fire(view.container.querySelector("button[aria-label='改名']") as Element, "click");
    const area = view.container.querySelector("textarea") as HTMLTextAreaElement;
    Object.defineProperty(area, "form", { get: () => area.closest("form") });
    ownValue(area)?.set?.call(area, "新的标题");
    await page.fire(area, "input");

    // Safari: the composition has ended by the time the key arrives, and only keyCode says so.
    await page.fire(area, "keydown", { key: "Enter", keyCode: 229, isComposing: false });
    await wait(100);
    expect(renamed).toEqual([]);

    // Enter on its own saves, as before.
    await page.fire(area, "keydown", { key: "Enter", keyCode: 13, isComposing: false });
    await wait(100);
    expect(renamed).toEqual(["新的标题"]);
  } finally {
    delete elements.requestSubmit;
    delete scope.ResizeObserver;
  }
});

test("a part of a series is renamed without its hashtags, and keeps them when saved", async () => {
  const renamed: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") return Response.json({});
    const { title } = JSON.parse(String(init.body)) as { title: string };
    renamed.push(title);
    return Response.json({ ...VIDEO, title });
  }) as unknown as typeof fetch;
  elements.requestSubmit = function (this: HTMLFormElement) {
    const { Event: DomEvent } = page.window as unknown as { Event: typeof Event };
    this.dispatchEvent(new DomEvent("submit", { bubbles: true, cancelable: true }));
  };
  scope.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const part: VideoDetail = {
    ...VIDEO,
    title: "第二节：装好 Codex #Codex做AI漫剧",
    series: { id: "s1", title: "Codex做AI漫剧", index: 2, total: 9 },
  };
  try {
    // The heading's way to its series is a link: it needs a router around it.
    const root = createRootRoute({ component: () => createElement(VideoHeading, { video: part }) });
    const series = createRoute({ getParentRoute: () => root, path: "/series/$id" });
    const router = createRouter({
      routeTree: root.addChildren([series]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const view = await page.mount(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(RouterProvider, { router }),
      ),
    );
    await wait(100);
    expect(view.container.querySelector(".heading-text")?.textContent).toBe("第二节：装好 Codex");
    expect(view.container.querySelector(".heading-tags")).toBeNull();
    await page.fire(view.container.querySelector("button[aria-label='改名']") as Element, "click");
    const area = view.container.querySelector("textarea") as HTMLTextAreaElement;
    expect(area.value).toBe("第二节：装好 Codex");
    Object.defineProperty(area, "form", { get: () => area.closest("form") });
    ownValue(area)?.set?.call(area, "装好 Codex");
    await page.fire(area, "input");
    await page.fire(area, "keydown", { key: "Enter", keyCode: 13, isComposing: false });
    await wait(100);
    expect(renamed).toEqual(["装好 Codex #Codex做AI漫剧"]);
  } finally {
    delete elements.requestSubmit;
    delete scope.ResizeObserver;
  }
});
