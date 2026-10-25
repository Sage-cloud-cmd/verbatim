import { expect, mock, test } from "bun:test";
import { recognizePage, type VideoPage } from "../capture/pages";

// A Bilibili tab as `captureTab` reaches it: each main-world step (`view`, `player`, `subtitle`)
// answers what the test says the site answers.

const PAGE = "https://www.bilibili.com/video/BV1ab411c7de";
let site: Record<string, unknown> = {};
let tabUrl = PAGE;

mock.module("wxt/browser", () => ({
  browser: {
    tabs: { get: async () => ({ url: tabUrl }) },
    scripting: {
      executeScript: async ({ args }: { args: [string, ...unknown[]] }) => [
        { result: site[args[0]] ?? null },
      ],
    },
  },
}));
const { captureTab } = await import("./capture");

const page = recognizePage(PAGE) as Extract<VideoPage, { platform: "bilibili" }>;

test("a Bilibili video without captions goes over as its link, with the title and length already read", async () => {
  tabUrl = PAGE;
  site = {
    view: {
      aid: 170001,
      title: "线性代数 第一讲",
      duration: 2_700,
      pages: [{ cid: 5, duration: 2_700 }],
    },
    player: { subtitles: [] },
  };
  expect(await captureTab(1, page)).toEqual({
    ok: true,
    value: { kind: "link", pageUrl: PAGE, title: "线性代数 第一讲", durationMs: 2_700_000 },
  });
});

test("when the video's record cannot be read, the bare link still goes over", async () => {
  tabUrl = PAGE;
  site = {};
  expect(await captureTab(1, page)).toEqual({ ok: true, value: { kind: "link", pageUrl: PAGE } });
});

test("captures from part 2 of a video in parts are named after the part, and as long as it", async () => {
  tabUrl = `${PAGE}?p=2`;
  const second = recognizePage(tabUrl) as Extract<VideoPage, { platform: "bilibili" }>;
  site = {
    view: {
      aid: 170001,
      title: "线性代数",
      duration: 3_000,
      pages: [
        { cid: 5, part: "第一讲", duration: 1_200 },
        { cid: 6, part: "第二讲", duration: 1_800 },
      ],
    },
    player: { subtitles: [{ lan: "zh-CN", subtitle_url: "//aisubtitle.hdslb.com/bfs/zh.json" }] },
    subtitle: { body: [{ from: 0, to: 2, content: "大家好" }] },
  };
  const captured = await captureTab(1, second);
  expect(captured.ok && captured.value).toMatchObject({
    kind: "subtitles",
    title: "线性代数 · 第二讲",
    durationMs: 1_800_000,
  });
});
