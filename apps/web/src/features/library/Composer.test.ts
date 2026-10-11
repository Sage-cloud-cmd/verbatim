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
const { Composer } = (await import(untyped("./Composer.tsx"))) as {
  Composer: FunctionComponent<{
    limits: { maxActiveJobsPerUser: number; maxUploadBytes: number } | undefined;
    activeJobs: number;
  }>;
};

const LIMITS = { maxActiveJobsPerUser: 3, maxUploadBytes: 500 * 1024 * 1024 };
const YOUTUBE = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

async function openComposer() {
  const view = await page.show(createElement(Composer, { limits: LIMITS, activeJobs: 0 }));
  const field = () => view.container.querySelector("#composer-input") as HTMLInputElement;
  return {
    ...view,
    field,
    /** Types into the link box and presses Enter. */
    async submit(text: string) {
      await page.type(field(), text);
      await page.fire(view.container.querySelector("form.composer-row") as Element, "submit");
    },
    error: () => view.container.querySelector(".composer .note-error"),
  };
}

test("the server's sentence about 小鹅通 and YouTube links every place it points to", async () => {
  // The words of EXTENSION_ONLY in apps/api/src/library/library.ts.
  page.api.answer("POST /api/videos", {
    status: 422,
    json: {
      error: {
        code: "unsupported_source",
        message:
          "小鹅通和 YouTube 的视频要在电脑上用 Verbatim 浏览器扩展导入；手机上请先录屏再上传。",
      },
    },
  });
  const composer = await openComposer();
  await composer.submit(YOUTUBE);

  const note = composer.error();
  if (!note) throw new Error("no error on screen");
  const links = [...note.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
  expect(links).toEqual([
    ["浏览器扩展", "/connect/extension"],
    ["先录屏再上传", "/mobile"],
  ]);
});

test("a link that was taken says it will be transcribed at once; one already in the library says so", async () => {
  const summary = {
    id: "v1",
    title: "B 站视频",
    platform: "bilibili",
    sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
    durationMs: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcript: { state: "queued", position: 1 },
    notes: { state: "waiting" },
    coverUrl: null,
  };
  const composer = await openComposer();
  page.api.answer("POST /api/videos", { json: { video: summary, reused: false } });
  await composer.submit("https://www.bilibili.com/video/BV1xx411c7mD");
  await page.wait(100);
  expect(page.toasts()).toEqual(["已提交，马上开始转录"]);

  page.api.answer("POST /api/videos", {
    json: { video: { ...summary, transcript: { state: "ready" } }, reused: true },
  });
  await composer.submit("https://www.bilibili.com/video/BV1xx411c7mD");
  await page.wait(100);
  expect(page.toasts()).toContain("这个视频已经在库里了");
});

test("a server error that says nothing but its own code is not shown as that code", async () => {
  page.api.answer("POST /api/videos", {
    status: 409,
    json: { error: { code: "conflict", message: "conflict" } },
  });
  const composer = await openComposer();
  await composer.submit(YOUTUBE);
  const shown = composer.error()?.textContent ?? "";
  expect(shown).not.toContain("conflict");
  expect(shown).toContain("状态已经变了");
});
