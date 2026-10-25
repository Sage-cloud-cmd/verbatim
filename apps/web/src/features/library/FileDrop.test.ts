import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createElement, type FunctionComponent } from "react";
import { openFormPage } from "../../testing/formPage";
import { untyped } from "../../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(async () => {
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
const drop = (await import(untyped("./FileDrop.tsx"))) as {
  FileDropZone: FunctionComponent;
  installFileDrops: (elsewhere: (file: File) => void) => () => void;
  handOver: (file: File) => void;
};

/** Files dropped where nothing takes them, as the app's layout is told of them. */
const elsewhere: File[] = [];
afterAll(drop.installFileDrops((file) => elsewhere.push(file)));
const elements = (page.window as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement
  .prototype as unknown as Record<string, unknown>;
const scrolled: string[] = [];
elements.scrollIntoView = function (this: Element) {
  scrolled.push(this.className);
};
afterAll(() => {
  delete elements.scrollIntoView;
});
afterAll(page.close);
beforeEach(() => {
  elsewhere.length = 0;
  scrolled.length = 0;
});

const LIMITS = { maxActiveJobsPerUser: 3, maxUploadBytes: 500 * 1024 * 1024 };
const VIDEO = () => new File(["一段录音"], "组会录音.m4a", { type: "audio/mp4" });

/** A drag from the computer: `files` true carries files, false something else (a link, text). */
const drag = (type: string, files = true, file?: File) =>
  page.fire(page.window, type, {
    dataTransfer: { types: files ? ["Files"] : ["text/plain"], files: file ? [file] : [] },
  });
const uploadsAsked = () => page.api.calls.filter((c) => c.route === "POST /api/uploads");

/** The library: its composer, and the layer the layout puts over the page. */
const library = () =>
  page.show(
    createElement(
      "div",
      null,
      createElement(Composer, { limits: LIMITS, activeJobs: 0 }),
      createElement(drop.FileDropZone),
    ),
  );
/** Any other page: no composer, the same layer. */
const otherPage = () =>
  page.show(
    createElement("div", null, createElement("p", null, "设置"), createElement(drop.FileDropZone)),
  );

test("a file dragged over the library says it goes up when let go, and does, wherever it lands", async () => {
  const view = await library();
  await drag("dragenter");
  expect(view.container.querySelector(".drop-zone")?.textContent).toContain("松开就上传");
  const over = await drag("dragover");
  expect(over.defaultPrevented).toBe(true);

  const dropped = await drag("drop", true, VIDEO());
  // Not opened by the browser in place of the page; on its way up; its card brought into view.
  expect(dropped.defaultPrevented).toBe(true);
  expect(view.container.querySelector(".drop-zone")).toBeNull();
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(1);
  expect(scrolled).toContain("composer");
  expect(elsewhere).toEqual([]);
});

test("on another page a dropped file is kept, not opened, and offered to the library", async () => {
  const view = await otherPage();
  await drag("dragenter");
  expect(view.container.querySelector(".drop-zone")?.textContent).toContain("要到视频库上传");
  expect((await drag("dragover")).defaultPrevented).toBe(true);
  const file = VIDEO();
  const dropped = await drag("drop", true, file);
  expect(dropped.defaultPrevented).toBe(true);
  expect(elsewhere).toEqual([file]);
  expect(uploadsAsked()).toHaveLength(0);
});

test("the file goes up when the person takes it to the library, and only then", async () => {
  // Opening the library on its own uploads nothing.
  await library();
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(0);
  // Taken there with 「去上传」.
  await otherPage();
  drop.handOver(VIDEO());
  await library();
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(1);
  // Once: coming back to the library later does not send it again.
  await otherPage();
  await library();
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(1);
});

test("on the library already (come back to another way), a file handed over goes up at once", async () => {
  await library();
  drop.handOver(VIDEO());
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(1);
  // And is not held for the next time the library opens.
  await otherPage();
  await library();
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(1);
});

test("a file handed over that the library does not take right away never goes up later", async () => {
  await otherPage();
  drop.handOver(VIDEO());
  // The library did not open (the person stayed); a while later they go there.
  await page.wait(15_000);
  await library();
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(0);
});

test("what is not a file (a link, some text) is left to the browser", async () => {
  const view = await library();
  await drag("dragenter", false);
  expect(view.container.querySelector(".drop-zone")).toBeNull();
  expect((await drag("dragover", false)).defaultPrevented).toBe(false);
  expect((await drag("drop", false)).defaultPrevented).toBe(false);
});

test("the layer goes once the file has left the window", async () => {
  const view = await library();
  // Crossing from one element of the page to another: one in, one out, still over the page.
  await drag("dragenter");
  await drag("dragenter");
  await drag("dragleave");
  expect(view.container.querySelector(".drop-zone")).not.toBeNull();
  await drag("dragleave");
  expect(view.container.querySelector(".drop-zone")).toBeNull();
});
