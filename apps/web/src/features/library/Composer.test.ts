import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { useQueryClient } from "@tanstack/react-query";
import { createElement, type FunctionComponent, useState } from "react";
import { openFormPage } from "../../testing/formPage";
import { untyped } from "../../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(async () => {
  // The upload belongs to the tab, not to a test: nothing of it is left for the next one.
  await page.settle(() => uploads.dismissUpload());
  await page.finish();
  jest.useRealTimers();
});
const uploads = (await import(untyped("./uploads.ts"))) as { dismissUpload: () => void };
const { Composer } = (await import(untyped("./Composer.tsx"))) as {
  Composer: FunctionComponent<{
    limits: { maxActiveJobsPerUser: number; maxUploadBytes: number } | undefined;
    activeJobs: number;
  }>;
};
// Files dropped on the page reach the composer through the app's own listeners (the layout
// installs them); a file going up brings the composer into view, which the stand-in page cannot.
const drops = (await import(untyped("./FileDrop.tsx"))) as {
  installFileDrops: (on: { elsewhere: (file: File) => void; refused: () => void }) => () => void;
};
afterAll(drops.installFileDrops({ elsewhere: () => undefined, refused: () => undefined }));
const elements = (page.window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement
  .prototype as unknown as Record<string, unknown>;
elements.scrollIntoView = () => undefined;
afterAll(() => {
  delete elements.scrollIntoView;
});
// Last: the page's globals go once nothing needs them any more.
afterAll(page.close);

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
      await this.send();
    },
    /** Presses Enter with whatever is in the box. */
    send: () => page.fire(view.container.querySelector("form.composer-row") as Element, "submit"),
    error: () => view.container.querySelector(".composer .note-error"),
    /** A file dropped on the page; an empty one is refused on the spot. */
    drop: (file: File) =>
      page.fire(page.window, "drop", { dataTransfer: { types: ["Files"], files: [file] } }),
  };
}

const EMPTY = () => new File([], "empty.mp4", { type: "video/mp4" });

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

test("a link that was taken says its place in the queue; one already in the library says so", async () => {
  const summary = {
    id: "v1",
    title: "B 站视频",
    platform: "bilibili",
    sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
    durationMs: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcript: { state: "queued", position: 3 },
    notes: { state: "waiting" },
    coverUrl: null,
  };
  const composer = await openComposer();
  page.api.answer("POST /api/videos", { json: { video: summary, reused: false } });
  await composer.submit("https://www.bilibili.com/video/BV1xx411c7mD");
  await page.wait(100);
  expect(page.toasts()).toEqual(["已提交，排第 3 位"]);

  page.api.answer("POST /api/videos", {
    json: { video: { ...summary, transcript: { state: "ready" } }, reused: true },
  });
  await composer.submit("https://www.bilibili.com/video/BV1xx411c7mD");
  await page.wait(100);
  expect(page.toasts()).toContain("这个视频已经在库里了");
});

test("a link already in the library is said to be queued again only if the page held it as failed", async () => {
  const video = {
    id: "v2",
    title: "B 站视频",
    platform: "bilibili",
    sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mE",
    durationMs: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcript: { state: "queued", position: 2 },
    notes: { state: "waiting" },
    coverUrl: null,
  };
  /** The composer on a page that holds the video as `transcript` says (a list, its own page). */
  const holding = (transcript: unknown) => {
    const Held = () => {
      const client = useQueryClient();
      useState(() => client.setQueryData(["video", "v2"], { ...video, transcript }));
      return null;
    };
    return page.show(
      createElement("div", null, createElement(Held), createElement(Composer, { limits: LIMITS, activeJobs: 0 })), // biome-ignore format: one row reads better
    );
  };
  const submit = async (view: { container: HTMLElement }) => {
    await page.type(view.container.querySelector("#composer-input") as Element, video.sourceUrl);
    await page.fire(view.container.querySelector("form.composer-row") as Element, "submit");
    await page.wait(100);
  };
  page.api.answer("POST /api/videos", { json: { video, reused: true } });
  await submit(await holding({ state: "failed", error: { code: "asr_failed", detail: null } }));
  expect(page.toasts()).toContain("这个视频已在库里，上次转录失败，已重新排队");
  await page.finish();

  // Queued already when the link came again (or sent twice while the server restarted).
  page.api.answer("POST /api/videos", { json: { video, reused: true } });
  await submit(await holding({ state: "queued", position: 2 }));
  expect(page.toasts()).toEqual(["已提交，排第 2 位"]);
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

const TAKEN = {
  video: {
    id: "v1",
    title: "B 站视频",
    platform: "bilibili",
    sourceUrl: "https://www.bilibili.com/video/BV1xx411c7mD",
    durationMs: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcript: { state: "queued", position: 1 },
    notes: { state: "waiting" },
    coverUrl: null,
  },
  reused: false,
};

test("the word about a file that did not go up goes away once a link is typed", async () => {
  const composer = await openComposer();
  await composer.drop(EMPTY());
  expect(composer.error()?.textContent).toContain("这是一个空文件");

  await page.type(composer.field(), "https://www.bilibili.com/video/BV1xx411c7mD");
  expect(composer.error()?.textContent ?? null).toBeNull();
});

test("nor does it outlast a link that went through", async () => {
  page.api.answer("POST /api/videos", { json: TAKEN });
  const composer = await openComposer();
  // The link is in the box first; the file that fails comes after, with nothing typed since.
  await page.type(composer.field(), "https://www.bilibili.com/video/BV1xx411c7mD");
  await composer.drop(EMPTY());
  expect(composer.error()?.textContent).toContain("这是一个空文件");

  await composer.send();
  await page.wait(100);
  expect(composer.error()?.textContent ?? null).toBeNull();
});

test("nor does it wait on the page for the next visit", async () => {
  const composer = await openComposer();
  await composer.drop(EMPTY());
  expect(composer.error()?.textContent).toContain("这是一个空文件");

  // Another page takes the place, then the library comes back.
  await composer.render(createElement("p", null, "别的页面"));
  expect(composer.error()?.textContent ?? null).toBeNull();
  await composer.render(createElement(Composer, { limits: LIMITS, activeJobs: 0 }));
  expect(composer.error()?.textContent ?? null).toBeNull();
});

/** A phone: touch is the pointer, and the clipboard holds `copied` for 粘贴 to read. */
function onAPhone(copied: string) {
  const scope = globalThis as unknown as {
    matchMedia: (query: string) => { matches: boolean };
    navigator: object;
  };
  const media = scope.matchMedia;
  scope.matchMedia = (query) => ({
    ...media(query),
    matches: query.includes("pointer: coarse") ? true : media(query).matches,
  });
  const clipboard = Object.getOwnPropertyDescriptor(scope.navigator, "clipboard");
  Object.defineProperty(scope.navigator, "clipboard", {
    configurable: true,
    get: () => ({ readText: async () => copied }),
  });
  return () => {
    scope.matchMedia = media;
    if (clipboard) Object.defineProperty(scope.navigator, "clipboard", clipboard);
  };
}

test("on a phone the tap after 粘贴 does not send what was just pasted", async () => {
  const restore = onAPhone("https://www.bilibili.com/video/BV1xx411c7mD");
  try {
    page.api.answer("POST /api/videos", { json: TAKEN });
    const composer = await openComposer();
    const button = () => composer.container.querySelector(".composer-go")?.textContent;
    expect(button()).toBe("粘贴");
    await page.fire(composer.container.querySelector(".composer-go") as Element, "click");
    // The same place now says 转录; a double tap lands on it a moment after the first.
    expect(composer.field().value).toBe("https://www.bilibili.com/video/BV1xx411c7mD");
    expect(button()).toBe("转录");
    await page.wait(150);
    await composer.send();
    await page.wait(100);
    expect(page.api.calls.filter((c) => c.route === "POST /api/videos")).toHaveLength(0);

    // A person who has looked at it sends it as before.
    await page.wait(400);
    await composer.send();
    await page.wait(100);
    expect(page.api.calls.filter((c) => c.route === "POST /api/videos")).toHaveLength(1);
  } finally {
    restore();
  }
});

// ---------------------------------------------------------------- ⌘V anywhere on the library

const SHARED = "【线性代数】特征值的几何意义 https://b23.tv/AbC123x 复制这段话打开哔哩哔哩";

/** ⌘V with `text` on the clipboard, wherever the focus is: whether the page took it. */
const pasteOnPage = async (text: string) => {
  const event = await page.fire(page.document, "paste", {
    clipboardData: { getData: (kind: string) => (kind === "text/plain" ? text : "") },
  });
  return event.defaultPrevented;
};

test("on a computer a link pasted on the page fills the box and puts the cursor there, unsent", async () => {
  const composer = await openComposer();
  expect(await pasteOnPage(SHARED)).toBe(true);
  expect(composer.field().value).toBe(SHARED);
  expect(page.focused()).toBe(composer.field());
  await page.wait(500);
  expect(page.api.calls.filter((c) => c.route === "POST /api/videos")).toHaveLength(0);
});

test("a paste meant for a field, or without a link in it, is left where it was going", async () => {
  const composer = await openComposer();
  // Text that holds no link: not the composer's.
  expect(await pasteOnPage("这一段没有链接")).toBe(false);
  expect(composer.field().value).toBe("");
  // The search box (or any field) has the cursor: the paste is its own.
  const search = page.document.createElement("input");
  search.setAttribute("type", "search");
  page.document.body.append(search);
  search.focus();
  expect(await pasteOnPage(SHARED)).toBe(false);
  expect(composer.field().value).toBe("");
  search.remove();
});

test("on a phone a paste on the page is not taken: 粘贴 is the way there", async () => {
  const restore = onAPhone(SHARED);
  try {
    const composer = await openComposer();
    expect(await pasteOnPage(SHARED)).toBe(false);
    expect(composer.field().value).toBe("");
  } finally {
    restore();
  }
});
