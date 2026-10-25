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
  installFileDrops: (on: {
    elsewhere: (file: File) => void;
    refused: (file: File, why: string) => void;
  }) => () => void;
  handOver: (file: File) => void;
  useInstallGuideDrops: () => void;
};

/** Files dropped where nothing takes them, as the app's layout is told of them. */
const elsewhere: File[] = [];
/** Files dropped that are not taken at all, and why, as the layout is told of them. */
const refused: string[] = [];
afterAll(
  drop.installFileDrops({
    elsewhere: (file) => elsewhere.push(file),
    refused: (file, why) => refused.push(`${file.name} ${why}`),
  }),
);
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
  refused.length = 0;
  scrolled.length = 0;
});

const LIMITS = { maxActiveJobsPerUser: 3, maxUploadBytes: 500 * 1024 * 1024 };
const VIDEO = () => new File(["一段录音"], "组会录音.m4a", { type: "audio/mp4" });

/**
 * A drag from the computer: `files` true carries files, false something else (a link, text).
 * `type`: what the browser says the dragged file is while it is on its way (it gives no name).
 */
const drag = (event: string, files = true, file?: File, type = "audio/mp4") =>
  page.fire(page.window, event, {
    dataTransfer: {
      types: files ? ["Files"] : ["text/plain"],
      items: files ? [{ kind: "file", type }] : [{ kind: "string", type: "text/plain" }],
      files: file ? [file] : [],
    },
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

const PDF = () => new File(["%PDF"], "讲义.pdf", { type: "application/pdf" });
const PACKAGE = () => new File(["PK"], "verbatim-extension.zip", { type: "application/zip" });
const layer = (view: { container: HTMLElement }) =>
  view.container.querySelector(".drop-zone")?.textContent ?? null;

test("a file that is not sound or video is not uploaded: the layer says so before it is let go", async () => {
  const view = await library();
  await drag("dragenter", true, undefined, "application/pdf");
  expect(layer(view)).toContain("只能上传视频或音频");
  // The box does not light up for it either.
  expect(view.container.querySelector(".composer-field")?.getAttribute("data-dragging")).toBe(
    "false",
  );
  // Let go: not opened by the browser in place of the page, not uploaded, and told why.
  const dropped = await drag("drop", true, PDF(), "application/pdf");
  expect(dropped.defaultPrevented).toBe(true);
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(0);
  expect(refused).toEqual(["讲义.pdf not-media"]);
});

test("on another page such a file is not offered to the library", async () => {
  await otherPage();
  await drag("dragenter", true, undefined, "application/pdf");
  await drag("drop", true, PDF(), "application/pdf");
  // Nor is the extension's install package, away from its guide.
  await drag("dragenter", true, undefined, "application/zip");
  await drag("drop", true, PACKAGE(), "application/zip");
  expect(elsewhere).toEqual([]);
  expect(refused).toEqual(["讲义.pdf not-media", "verbatim-extension.zip not-media"]);
});

test("the install package dropped on its guide is told it goes onto the extensions page", async () => {
  const Guide = () => {
    drop.useInstallGuideDrops();
    return createElement("div", null, createElement("p", null, "把安装包拖进去"));
  };
  const view = await page.show(
    createElement("div", null, createElement(Guide), createElement(drop.FileDropZone)),
  );
  await drag("dragenter", true, undefined, "application/zip");
  expect(layer(view)).toContain("安装包要拖到扩展管理页上");
  await drag("drop", true, PACKAGE(), "application/zip");
  expect(refused).toEqual(["verbatim-extension.zip install"]);
  expect(elsewhere).toEqual([]);
});

test("a video the browser gives no type for (an mkv) is taken by its name", async () => {
  const view = await library();
  await drag("dragenter", true, undefined, "");
  expect(layer(view)).toContain("松开就上传");
  await drag("drop", true, new File(["mkv"], "讲座.mkv", { type: "" }), "");
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(1);
  expect(refused).toEqual([]);
});

test("a sound file the server takes no such format of (an .amr) is refused, as 上传 refuses it", async () => {
  await library();
  for (const type of ["", "audio/amr"]) {
    await drag("dragenter", true, undefined, type);
    await drag("drop", true, new File(["amr"], "录音.amr", { type }), type);
  }
  await page.wait(50);
  expect(uploadsAsked()).toHaveLength(0);
  expect(refused).toEqual(["录音.amr not-media", "录音.amr not-media"]);
});

test("a big .m4v dropped is offered like any video: it goes up as its sound", async () => {
  await otherPage();
  const MB = 1024 * 1024;
  // As the browser describes a dropped file; its bytes are not read here.
  const big = { name: "课.m4v", type: "video/x-m4v", size: 60 * MB } as File;
  const small = { name: "片段.m4v", type: "video/x-m4v", size: 10 * MB } as File;
  for (const file of [big, small]) {
    await drag("dragenter", true, undefined, file.type);
    await drag("drop", true, file, file.type);
  }
  expect(elsewhere).toEqual([big]);
  expect(refused).toEqual(["片段.m4v not-media"]);
});
