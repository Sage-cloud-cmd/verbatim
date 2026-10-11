import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { openFormPage } from "../../testing/formPage";
import { untyped } from "../../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(async () => {
  await page.finish();
  jest.useRealTimers();
});
afterAll(page.close);
const { VideoList } = (await import(untyped("./VideoList.tsx"))) as {
  VideoList: FunctionComponent<{
    maxActive: number | undefined;
    category: string | undefined;
    sort: string;
    onPickTag: (tag: string) => void;
    onShowAll: () => void;
  }>;
};

/** A library page listing `category`, with nothing in it. */
async function emptyShelf(category: string) {
  page.api.answer("GET /api/videos", { json: { items: [], total: 0, nextCursor: null } });
  let shownAll = 0;
  const view = await page.show(
    createElement(VideoList, {
      maxActive: 3,
      category,
      sort: "newest",
      onPickTag: () => {},
      onShowAll: () => {
        shownAll += 1;
      },
    }),
  );
  return {
    text: () => view.container.querySelector(".shelf-empty")?.textContent,
    showAll: () =>
      [...view.container.querySelectorAll("button")].find((b) => b.textContent === "看全部"),
    shownAll: () => shownAll,
  };
}

test("a failed or in-progress shelf that has emptied says it is done, and leads to everything", async () => {
  for (const category of ["failed", "active"]) {
    const shelf = await emptyShelf(category);
    // Videos that finished or were retried left; "no videos here" would read as a mistake.
    expect(shelf.text()).toContain("这里的都处理完了");
    const button = shelf.showAll();
    if (!button) throw new Error("no 看全部");
    await page.fire(button, "click");
    expect(shelf.shownAll()).toBe(1);
  }
});

test("a shelf of a topic that has no videos keeps saying so", async () => {
  const shelf = await emptyShelf("#家庭教育");
  expect(shelf.text()).toBe("这个分类下还没有视频。");
  expect(shelf.showAll()).toBeUndefined();
});
