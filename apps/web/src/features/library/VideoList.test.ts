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

const video = (id: string, transcript: unknown, notes: unknown) => ({
  id,
  title: `视频 ${id}`,
  platform: "upload",
  sourceUrl: null,
  durationMs: 60_000,
  createdAt: "2026-10-01T00:00:00.000Z",
  transcript,
  notes,
  coverUrl: null,
});

test("a card says what its button does in the words of the video's own page", async () => {
  const failed = (code: string) => ({ state: "failed", error: { code, detail: null } });
  page.api.answer("GET /api/videos", {
    json: {
      items: [
        video("a", failed("download_failed"), { state: "waiting" }),
        video("b", { state: "ready" }, failed("llm_failed")),
        video("c", failed("asr_not_configured"), { state: "waiting" }),
        video("d", { state: "ready" }, { state: "unconfigured" }),
        video("e", { state: "ready" }, { state: "none" }),
      ],
      total: 5,
      nextCursor: null,
    },
  });
  const view = await page.show(
    createElement(VideoList, {
      maxActive: 3,
      category: undefined,
      sort: "newest",
      onPickTag: () => {},
      onShowAll: () => {},
    }),
  );
  const card = (n: number) => {
    const el = view.container.querySelectorAll(".card")[n];
    return {
      state: el?.querySelector(".card-state")?.textContent,
      acts: [...(el?.querySelectorAll(".card-act") ?? [])].map((a) => a.textContent),
    };
  };
  // A transcript that failed is transcribed again; notes that failed are generated again.
  expect(card(0).acts).toEqual(["重新转录"]);
  expect(card(1).acts).toEqual(["重新生成"]);
  // A missing key sends to the settings, under the same name wherever it is.
  expect(card(2).acts).toEqual(["去设置", "重新转录"]);
  expect(card(3)).toEqual({ state: "未配置笔记模型", acts: ["去设置"] });
  expect(card(4).acts).toEqual(["生成笔记"]);
});

test("a shelf of a topic that has no videos keeps saying so", async () => {
  const shelf = await emptyShelf("#家庭教育");
  expect(shelf.text()).toBe("这个分类下还没有视频。");
  expect(shelf.showAll()).toBeUndefined();
});
