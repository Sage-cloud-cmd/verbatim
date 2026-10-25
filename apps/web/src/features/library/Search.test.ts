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
  expect(results.heading()).toBe("搜索结果 · 19 条，来自 2 个视频");
  expect(rows(page.document.body).map((row) => row.meta)).toEqual([
    "本地上传17 处",
    "本地上传2 处",
  ]);
  // By that count, not by the lines loaded so far.
  expect(toggles().map((b) => b.textContent)).toEqual(["还有 16 处 · 展开", "还有 1 处 · 展开"]);
});

/** The quiet buttons under the rows (展开, 收起, what is left to load), in order. */
const toggles = () => [...page.document.body.querySelectorAll(".hit-more")];
/** The searches asked for so far. */
const searches = () => requested.filter((url) => url.includes("/api/search"));
/** Tells every watcher of 加载更多 still at work that it has scrolled into view. */
async function scrolledToTheEnd() {
  for (const watch of Watching.all.filter((w) => !w.gone)) {
    await page.settle(() => watch.callback([{ isIntersecting: true }]));
  }
}

/** Video `n`'s matching lines number `from` to `to` (one every ten seconds), in spoken order. */
const linesOf = (n: number, from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => line(n, (from + i) * 10));

/**
 * The first page for three videos with forty matches each, as the server hands it out: three of
 * each one's lines a turn, so ten of each.
 */
const busyVideos = {
  hits: [0, 3, 6, 9].flatMap((at) =>
    [1, 2, 3].flatMap((n) => linesOf(n, at, Math.min(at + 3, 10))),
  ),
  total: 120,
  nextCursor: "page-2",
  videos: [1, 2, 3].map((n) => ({ videoId: `v${n}`, title: `视频 ${n}`, hits: 40 })),
};

test("once every video has its row, the next pages are not fetched by themselves", async () => {
  page.api.answer("GET /api/search", { json: busyVideos });
  const results = await search();
  await scrolledToTheEnd();
  expect(searches()).toHaveLength(1);
  // What is left are more of these videos' lines: each row says how many, and opens them itself.
  expect(results.more()).toBeUndefined();
  expect(results.heading()).toBe("搜索结果 · 120 条，来自 3 个视频");
  expect(toggles().map((b) => b.textContent)).toEqual(Array(3).fill("还有 37 处 · 展开"));
});

test("opening a row asks for the rest of that video's lines and shows them all", async () => {
  page.api.answer("GET /api/search", { json: busyVideos });
  await search();
  const answer = page.api.hold("GET /api/search");
  await page.fire(toggles()[1] as Element, "click");
  expect(searches().at(-1)).toContain("videoId=v2");
  expect(toggles().map((b) => b.textContent)).toEqual(["还有 37 处 · 展开", "收起", "还有 37 处 · 展开"]); // biome-ignore format: one row reads better
  expect(page.document.body.querySelector(".hit-more-note")?.textContent).toBe(
    "正在加载其余 30 处…",
  );

  await answer({ json: { hits: linesOf(2, 0, 40), total: 40, nextCursor: null } });
  expect(rows(page.document.body).map((row) => row.lines.length)).toEqual([3, 40, 3]);
  expect(page.document.body.querySelector(".hit-more-note")).toBeNull();
});

test("a row with more lines than come at once offers the rest", async () => {
  const many = { ...busyVideos, videos: [{ videoId: "v1", title: "视频 1", hits: 70 }] };
  page.api.answer("GET /api/search", () => {
    const asked = new URL(requested.at(-1) ?? "", "http://localhost").searchParams;
    if (asked.get("videoId") !== "v1") return { json: { ...many, hits: linesOf(1, 0, 3) } };
    return asked.get("cursor")
      ? { json: { hits: linesOf(1, 50, 70), total: 70, nextCursor: null } }
      : { json: { hits: linesOf(1, 0, 50), total: 70, nextCursor: "more-of-v1" } };
  });
  await search();
  await page.fire(toggles()[0] as Element, "click");
  expect(toggles().map((b) => b.textContent)).toEqual(["还有 20 处没加载 · 加载", "收起"]);
  await page.fire(toggles()[0] as Element, "click");
  expect(searches().at(-1)).toContain("cursor=more-of-v1");
  expect(rows(page.document.body)[0]?.lines).toHaveLength(70);
  expect(toggles().map((b) => b.textContent)).toEqual(["收起"]);
});

test("without the server's count per video, a page that brought no other video stops the loading", async () => {
  const pages = [
    { hits: [line(1, 5), line(2, 10)], total: 6, nextCursor: "p2" },
    { hits: [line(1, 15), line(2, 20)], total: 6, nextCursor: "p3" },
    { hits: [line(1, 25), line(2, 30)], total: 6, nextCursor: null },
  ];
  page.api.answer("GET /api/search", () => ({ json: pages.shift() }));
  const results = await search();
  // The first page brought two videos: the next may bring more, and comes by itself.
  await scrolledToTheEnd();
  expect(searches()).toHaveLength(2);
  // That one brought none: the rest waits to be asked for.
  await scrolledToTheEnd();
  expect(searches()).toHaveLength(2);
  const more = results.more();
  expect(more?.textContent).toBe("已显示 4 / 6 · 加载更多");
  await page.fire(more as Element, "click");
  expect(searches()).toHaveLength(3);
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
