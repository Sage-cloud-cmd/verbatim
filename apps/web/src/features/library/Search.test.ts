import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { SearchHit } from "@verbatim/contract";
import { createElement, type FunctionComponent } from "react";
import { openFormPage } from "../../testing/formPage";
import { untyped } from "../../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
const requested: string[] = [];
const answering = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  requested.push(String(input instanceof Request ? input.url : input));
  return answering(input, init);
}) as typeof fetch;

/** The browser's IntersectionObserver as far as a page can tell: it is told when to fire. */
class Watching {
  static all: Watching[] = [];
  gone = false;
  constructor(readonly callback: (entries: { isIntersecting: boolean }[]) => void) {
    Watching.all.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    this.gone = true;
  }
}
const realObserver = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;

beforeEach(() => {
  jest.useFakeTimers();
  requested.length = 0;
  Watching.all = [];
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = Watching;
});
afterEach(async () => {
  await page.finish();
  jest.useRealTimers();
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = realObserver;
});
afterAll(async () => {
  globalThis.fetch = answering;
  await page.close();
});
const { SearchBox, SearchResults, useLibrarySearch } = (await import(untyped("./Search.tsx"))) as {
  SearchBox: FunctionComponent<{
    value: string;
    onChange: (v: string) => void;
    onSubmit?: (v: string) => void;
  }>;
  SearchResults: FunctionComponent<{ search: unknown }>;
  useLibrarySearch: (term: string, asked?: string | null) => unknown;
};

const hit = (n: number, match: "title" | "transcript" = "transcript"): SearchHit => ({
  videoId: `v${n}`,
  title: `视频 ${n}`,
  platform: "upload",
  sourceUrl: null,
  coverUrl: null,
  match,
  startMs: match === "title" ? null : n * 1_000,
  snippet: `第 ${n} 句梯度下降`,
});

/** The results of a search for 梯度, as the library page shows them. */
async function search() {
  const Host = () => createElement(SearchResults, { search: useLibrarySearch("梯度") });
  const view = await page.show(createElement(Host));
  await page.wait(400);
  return {
    heading: () => view.container.querySelector(".shelf-label")?.textContent,
    hits: () => [...view.container.querySelectorAll(".hit")].map((el) => el.textContent ?? ""),
    more: () =>
      [...view.container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("加载更多"),
      ),
  };
}

test("the heading tells how many hits there are, and 加载更多 brings the rest", async () => {
  const pages = [
    { hits: [hit(1, "title"), hit(2)], total: 3, nextCursor: "next-page" },
    { hits: [hit(3)], total: 3, nextCursor: null },
  ];
  page.api.answer("GET /api/search", () => ({ json: pages.shift() }));
  const results = await search();

  // Two shown of three: not 「2 条」, which would say there is nothing more. How many videos they
  // come from is not known yet (this server does not count them).
  expect(results.heading()).toBe("搜索结果 · 前 2 条，共 3 条");
  expect(results.hits()).toHaveLength(2);
  expect(results.more()?.textContent).toBe("已显示 2 / 3 · 加载更多");

  const more = results.more();
  if (!more) throw new Error("no 加载更多");
  await page.fire(more, "click");
  expect(requested.at(-1)).toContain("cursor=next-page");
  expect(results.heading()).toBe("搜索结果 · 3 条，来自 3 个视频");
  expect(results.hits()).toHaveLength(3);
  expect(results.more()).toBeUndefined();
});

test("the rest of the hits load by themselves when 加载更多 scrolls into view", async () => {
  const pages = [
    { hits: [hit(1, "title"), hit(2)], total: 3, nextCursor: "next-page" },
    { hits: [hit(3)], total: 3, nextCursor: null },
  ];
  page.api.answer("GET /api/search", () => ({ json: pages.shift() }));
  const results = await search();
  expect(results.hits()).toHaveLength(2);
  expect(requested.filter((url) => url.includes("/api/search"))).toHaveLength(1);

  const watching = Watching.all.filter((watch) => !watch.gone).at(-1);
  if (!watching) throw new Error("nothing watches 加载更多");
  await page.settle(() => watching.callback([{ isIntersecting: true }]));
  expect(requested.at(-1)).toContain("cursor=next-page");
  expect(results.hits()).toHaveLength(3);
});

test("a search whose hits all fit has no 加载更多", async () => {
  page.api.answer("GET /api/search", {
    json: { hits: [hit(1), hit(2)], total: 2, nextCursor: null },
  });
  const results = await search();
  expect(results.heading()).toBe("搜索结果 · 2 条，来自 2 个视频");
  expect(results.more()).toBeUndefined();
});

/** A line of video `n` matching at `seconds`. */
const line = (n: number, seconds: number): SearchHit => ({
  ...hit(n),
  startMs: seconds * 1_000,
  snippet: `${seconds} 秒处的梯度下降`,
});

/** Each row's video, and the times its lines open the video at, as the page has them. */
function rows(container: Element) {
  return [...container.querySelectorAll(".hit")].map((row) => ({
    video: row.querySelector(".hit-head")?.getAttribute("href"),
    meta: row.querySelector(".hit-meta")?.textContent,
    lines: [...row.querySelectorAll(".hit-line")].map((a) => a.getAttribute("href")),
  }));
}

test("one row per video, its matching lines under it in spoken order, each opening that moment", async () => {
  page.api.answer("GET /api/search", {
    json: {
      // Taking turns across videos, as the server hands them out.
      hits: [hit(1, "title"), line(1, 30), line(2, 10), line(1, 5)],
      total: 4,
      nextCursor: null,
    },
  });
  await search();
  const shown = rows(page.document.body);
  expect(shown).toEqual([
    {
      video: "/videos/v1",
      meta: "本地上传3 处标题",
      lines: ["/videos/v1?t=5000", "/videos/v1?t=30000"],
    },
    { video: "/videos/v2", meta: "本地上传1 处", lines: ["/videos/v2?t=10000"] },
  ]);
});

test("the server's count per video is shown, and how many videos the hits come from", async () => {
  page.api.answer("GET /api/search", {
    json: {
      hits: [line(1, 5), line(2, 10)],
      total: 19,
      nextCursor: "more",
      videos: [
        { videoId: "v1", title: "视频 1", hits: 17 },
        { videoId: "v2", title: "视频 2", hits: 2 },
      ],
    },
  });
  const results = await search();
  expect(results.heading()).toBe("搜索结果 · 前 2 条，共 19 条，来自 2 个视频");
  expect(rows(page.document.body).map((row) => row.meta)).toEqual([
    "本地上传17 处",
    "本地上传2 处",
  ]);
});

test("a later page adds its lines to the rows already there", async () => {
  const pages = [
    { hits: [line(1, 10), line(2, 20)], total: 3, nextCursor: "next-page" },
    { hits: [line(1, 40)], total: 3, nextCursor: null },
  ];
  page.api.answer("GET /api/search", () => ({ json: pages.shift() }));
  const results = await search();
  const more = results.more();
  if (!more) throw new Error("no 加载更多");
  await page.fire(more, "click");
  expect(rows(page.document.body).map((row) => row.lines.length)).toEqual([2, 1]);
});

test("a video with many matches shows three until opened, so the next videos stay in sight", async () => {
  page.api.answer("GET /api/search", {
    json: {
      hits: [...[50, 10, 30, 5, 70].map((s) => line(1, s)), line(2, 20)],
      total: 6,
      nextCursor: null,
    },
  });
  await search();
  const toggle = () => page.document.body.querySelector(".hit-more");
  const shownTimes = () =>
    rows(page.document.body).map((row) => row.lines.map((href) => href?.replace(/^.*t=/, "")));
  expect(shownTimes()).toEqual([["10000", "30000", "50000"], ["20000"]]);
  expect(toggle()?.textContent).toBe("还有 2 处 · 展开");

  await page.fire(toggle() as Element, "click");
  expect(shownTimes()[0]).toEqual(["5000", "10000", "30000", "50000", "70000"]);
  expect(toggle()?.textContent).toBe("收起");
  expect(toggle()?.getAttribute("aria-expanded")).toBe("true");

  await page.fire(toggle() as Element, "click");
  expect(shownTimes()[0]).toHaveLength(3);
});

test("a new search starts with every row closed", async () => {
  page.api.answer("GET /api/search", {
    json: { hits: [50, 10, 30, 5, 70].map((s) => line(1, s)), total: 5, nextCursor: null },
  });
  const view = await results("梯度");
  const toggle = () => page.document.body.querySelector(".hit-more");
  await page.fire(toggle() as Element, "click");
  expect(toggle()?.textContent).toBe("收起");
  await view.change("梯度下降");
  expect(toggle()?.textContent).toBe("还有 2 处 · 展开");
});

/** The search box with a term in it, and the fingers that use it: Enter, and the ✕. */
async function searchBox(term: string) {
  const terms: string[] = [];
  const submitted: string[] = [];
  const view = await page.show(
    createElement(SearchBox, {
      value: term,
      onChange: (v) => terms.push(v),
      onSubmit: (v) => submitted.push(v),
    }),
  );
  // The page's stand-in elements have no blur() of their own.
  const blurred: string[] = [];
  (
    page.window as unknown as { HTMLElement: { prototype: Record<string, unknown> } }
  ).HTMLElement.prototype.blur = function (this: Element) {
    blurred.push(this.tagName);
  };
  const input = () => view.container.querySelector("input") as HTMLInputElement;
  return {
    input,
    terms,
    submitted,
    blurred,
    press: (props: Record<string, unknown>) => page.fire(input(), "keydown", props),
    clear: () => page.fire(view.container.querySelector(".search-clear") as Element, "click"),
  };
}

test("the keyboard's 搜索 key closes the keyboard so the results can be seen", async () => {
  const box = await searchBox("梯度");
  // (the page's stand-in elements keep the attribute's spelling as React wrote it)
  const hint = [...box.input().attributes].find((a) => a.name.toLowerCase() === "enterkeyhint");
  expect(hint?.value).toBe("search");
  await box.press({ key: "Enter", keyCode: 13 });
  expect(box.blurred).toEqual(["INPUT"]);
  // And it asks for the term, however short (see below).
  expect(box.submitted).toEqual(["梯度"]);
});

test("the Enter that picks a pinyin candidate is not a search", async () => {
  const box = await searchBox("tidu");
  await box.press({ key: "Enter", keyCode: 13, isComposing: true });
  // Safari sends it after the composition has ended, as keyCode 229.
  await box.press({ key: "Enter", keyCode: 229 });
  await box.press({ key: "a", keyCode: 65 });
  expect(box.blurred).toEqual([]);
  expect(box.submitted).toEqual([]);
});

// ---------------------------------------------------------------- a single character

/** The results for `term` as typed (`asked`: the term Enter was pressed on); the requests sent. */
async function results(term: string, asked: string | null = null) {
  const Host = ({ t, a }: { t: string; a: string | null }) =>
    createElement(SearchResults, { search: useLibrarySearch(t, a) });
  const view = await page.show(createElement(Host, { t: term, a: asked }));
  await page.wait(400);
  return {
    text: () => view.container.textContent ?? "",
    asked: () => requested.filter((url) => url.includes("/api/search")),
    /** The same page, the term changed (typed on, deleted back). */
    async change(next: string, nextAsked: string | null = asked) {
      await view.render(createElement(Host, { t: next, a: nextAsked }));
      await page.wait(400);
    },
  };
}

test("a single character typed is not searched: a second one, or Enter, is", async () => {
  page.api.answer("GET /api/search", { json: { hits: [hit(1)], total: 1, nextCursor: null } });
  const one = await results("梯");
  expect(one.asked()).toEqual([]);
  expect(one.text()).toContain("再输入一个字，或按回车搜索「梯」。");
  expect(one.text()).not.toContain("搜索中");

  await one.change("梯度");
  expect(one.asked()).toHaveLength(1);
  expect(one.asked()[0]).toContain(`q=${encodeURIComponent("梯度")}`);

  requested.length = 0;
  const entered = await results("梯", "梯");
  expect(entered.asked()).toHaveLength(1);
  expect(entered.text()).toContain("1 条");
});

test("going back to one character shows no hits of the longer term, but keeps its own", async () => {
  page.api.answer("GET /api/search", { json: { hits: [hit(1)], total: 1, nextCursor: null } });
  const view = await results("梯度");
  expect(view.text()).toContain("1 条");
  await view.change("梯");
  expect(view.text()).toContain("再输入一个字");
  expect(view.text()).not.toContain("视频 1");

  // Searched with Enter, then come back to (from a result): its hits are there, not the hint.
  await view.change("x", "x");
  expect(view.text()).toContain("视频 1");
  await view.change("x", null);
  expect(view.text()).toContain("视频 1");
  expect(view.text()).not.toContain("再输入一个字");
});

test("clearing the box leaves the cursor in it, for the next word", async () => {
  const box = await searchBox("梯度");
  await box.clear();
  expect(box.terms.at(-1)).toBe("");
  expect(box.input().value).toBe("");
  expect(page.focused()?.id).toBe("library-search");
});
