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
beforeEach(() => {
  jest.useFakeTimers();
  requested.length = 0;
});
afterEach(async () => {
  await page.finish();
  jest.useRealTimers();
});
afterAll(async () => {
  globalThis.fetch = answering;
  await page.close();
});
const { SearchResults, useLibrarySearch } = (await import(untyped("./Search.tsx"))) as {
  SearchResults: FunctionComponent<{ search: unknown }>;
  useLibrarySearch: (term: string) => unknown;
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

  // Two shown of three: not 「2 条」, which would say there is nothing more.
  expect(results.heading()).toBe("搜索结果 · 前 2 条，共 3 条");
  expect(results.hits()).toHaveLength(2);
  expect(results.more()?.textContent).toBe("已显示 2 / 3 · 加载更多");

  const more = results.more();
  if (!more) throw new Error("no 加载更多");
  await page.fire(more, "click");
  expect(requested.at(-1)).toContain("cursor=next-page");
  expect(results.heading()).toBe("搜索结果 · 3 条");
  expect(results.hits()).toHaveLength(3);
  expect(results.more()).toBeUndefined();
});

test("a search whose hits all fit has no 加载更多", async () => {
  page.api.answer("GET /api/search", {
    json: { hits: [hit(1), hit(2)], total: 2, nextCursor: null },
  });
  const results = await search();
  expect(results.heading()).toBe("搜索结果 · 2 条");
  expect(results.more()).toBeUndefined();
});
