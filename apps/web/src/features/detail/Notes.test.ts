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

const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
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

/** The notes endpoint: every request waits until the test answers it. */
function notesServer() {
  const waiting: ((notes: NotesData | null) => void)[] = [];
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => {
      waiting.push((notes) =>
        resolve(
          notes
            ? Response.json(notes)
            : Response.json({ error: { code: "not_found", message: "没有笔记" } }, { status: 404 }),
        ),
      );
    })) as unknown as typeof fetch;
  return {
    /** Answers the oldest request still open; null: there are no notes. */
    async answer(notes: NotesData | null) {
      const next = waiting.shift();
      if (!next) throw new Error("no request for the notes is waiting");
      await page.settle(() => next(notes));
    },
  };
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
  return {
    look: () => look(view.container),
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
