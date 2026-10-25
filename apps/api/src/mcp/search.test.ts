import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mcpTools } from "@verbatim/contract";
import { user } from "@verbatim/db";
import { testServer } from "../testing";
import { fakeLibrary, fakePipeline, fakeSegments, fakeVideo, noUploadLinks } from "./fake-library";
import { dbPipeline } from "./index";
import { type ToolContext, toolHandlers } from "./tools";

// search_videos across the whole library: the library takes turns across videos (a few matches of
// each, the one with more first) and counts every video's matches; what a model is shown has to
// say how far the topic reaches, gather each video's matches under it, and say what is not on the
// page and how to get it.

let server: ReturnType<typeof testServer>;
let ctx: ToolContext;
beforeEach(() => {
  server = testServer();
  server.db.insert(user).values({ id: "alice", name: "alice", email: "a@example.test" }).run();
  ctx = {
    library: server.library,
    uploadLinks: server.uploadLinks.owner,
    pipeline: dbPipeline(server.db),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  };
});
afterEach(() => server.cleanup());

/** A video whose transcript says 焦虑 `times` times, a minute apart, among other sentences. */
async function said(suffix: string, title: string, times: number): Promise<string> {
  const segments = Array.from({ length: times * 2 }, (_, i) => ({
    startMs: i * 30_000,
    endMs: i * 30_000 + 4_000,
    text: i % 2 === 0 ? `第 ${i / 2} 次说到焦虑。` : "换个话题。",
  }));
  const { video } = await server.library.importFromExtension("alice", {
    kind: "subtitles",
    pageUrl: `https://www.bilibili.com/video/BV1ab411c7d${suffix}`,
    title,
    language: "zh",
    segments,
  });
  return video.id;
}

const search = (args: Record<string, unknown>) =>
  toolHandlers.search_videos(ctx, mcpTools.search_videos.input.parse({ query: "焦虑", ...args }));

const headings = (text: string) => text.split("\n").filter((line) => line.startsWith("### "));

describe("across the library", () => {
  test("opens with every video and its count, then gathers each video's matches under it once", async () => {
    const course = await said("1", "一门讲学习方法的长课", 30);
    const talk = await said("2", "访谈", 4);
    const lecture = await said("3", "讲座", 1);

    const page = await search({ limit: 10 });
    const [first, second] = page.text.split("\n");
    expect(first).toBe(
      "「焦虑」共 35 处命中，涉及 3 个视频：《一门讲学习方法的长课》30 处、《访谈》4 处、《讲座》1 处。",
    );
    expect(second).toStartWith("本页 10 处，来自其中 3 个视频");
    // Turns put the course's matches on either side of the others'; each video is one section.
    expect(headings(page.text)).toEqual([
      "### 一门讲学习方法的长课（本页 6 处，共 30 处）",
      "### 访谈（本页 3 处，共 4 处）",
      "### 讲座（本页 1 处，共 1 处）",
    ]);
    const order = page.structured.hits.map((hit) => hit.video_id);
    expect(order).toEqual(
      [...order].sort(
        (a, b) => [course, talk, lecture].indexOf(a) - [course, talk, lecture].indexOf(b),
      ),
    );
    // Within a video, its matches in spoken order.
    const courseTimes = page.structured.hits
      .filter((hit) => hit.video_id === course)
      .flatMap((hit) => hit.matched_seconds);
    expect(courseTimes).toEqual([0, 60, 120, 180, 240, 300]);
    expect(page.structured.videos).toEqual([
      { video_id: course, title: "一门讲学习方法的长课", hits: 30 },
      { video_id: talk, title: "访谈", hits: 4 },
      { video_id: lecture, title: "讲座", hits: 1 },
    ]);
    expect(mcpTools.search_videos.output.safeParse(page.structured).success).toBe(true);
  });

  test("a video's matches from different turns that sit close together are one stretch of original, shown once", async () => {
    // Six matches two seconds apart: the page takes them in two turns, with the interview's
    // in between (0, 2, 4 s; then the interview; then 6, 8, 10 s).
    const close = Array.from({ length: 6 }, (_, i) => ({
      startMs: i * 2_000,
      endMs: i * 2_000 + 1_500,
      text: `焦虑之${i}。`,
    }));
    const { video } = await server.library.importFromExtension("alice", {
      kind: "subtitles",
      pageUrl: "https://www.bilibili.com/video/BV1ab411c7d1",
      title: "一段反复说同一个词的录音",
      language: "zh",
      segments: close,
    });
    await said("2", "访谈", 3);
    const turns = await server.library.search("alice", { q: "焦虑", limit: 9 });
    expect(turns.hits.map((hit) => (hit.videoId === video.id ? "A" : "B")).join("")).toBe(
      "AAABBBAAA",
    );

    const page = await search({ limit: 9 });
    const mine = page.structured.hits.filter((hit) => hit.video_id === video.id);
    expect(mine.map((hit) => hit.matched_seconds)).toEqual([[0, 2, 4, 6, 8, 10]]);
    expect(page.text.split("焦虑之0。焦虑之1。").length - 1).toBe(1);
    expect(headings(page.text)).toEqual([
      "### 一段反复说同一个词的录音（本页 6 处，共 6 处）",
      "### 访谈（本页 3 处，共 3 处）",
    ]);
  });

  test("names the videos a page did not get to, and says how to page or look in one of them", async () => {
    await said("1", "一门讲学习方法的长课", 30);
    await said("2", "访谈", 4);
    const lecture = await said("3", "讲座", 1);

    const page = await search({ limit: 4 });
    expect(headings(page.text)).toEqual([
      "### 一门讲学习方法的长课（本页 3 处，共 30 处）",
      "### 访谈（本页 1 处，共 4 处）",
    ]);
    expect(page.text).toContain(`本页没有轮到的视频：《讲座》1 处（video_id: \`${lecture}\`）。`);
    const cursor = page.structured.next_cursor;
    expect(cursor).not.toBeNull();
    expect(page.text.split("\n").at(-1)).toBe(
      `还有没列出的命中。下一页：用 next_cursor=${cursor} 再调用 search_videos（query 不变、不带 video_id），各视频接着轮流列出；只看某一个视频的全部命中，就带上它的 video_id 重新搜。`,
    );
  });

  test("a later page names no video as not reached: it cannot tell which earlier pages were through with", async () => {
    await said("1", "一门讲学习方法的长课", 30);
    await said("2", "访谈", 4);
    await said("3", "讲座", 1);
    const first = await search({ limit: 10 });
    // The lecture's one match was on the first page, and the second page is the others'.
    expect(headings(first.text)).toContain("### 讲座（本页 1 处，共 1 处）");
    const second = await search({ limit: 10, cursor: first.structured.next_cursor });
    expect(second.structured.hits.some((hit) => hit.title === "讲座")).toBe(false);
    expect(second.text).not.toContain("本页没有轮到的视频");
    expect(second.text).toContain("下一页：用 next_cursor=");
  });

  test("more videos than the library counts one by one: how many more is said as a least", async () => {
    for (let i = 0; i < 55; i++) {
      await server.library.importFromExtension("alice", {
        kind: "subtitles",
        pageUrl: `https://www.bilibili.com/video/BV1ab411c${String(i).padStart(3, "0")}`,
        title: `讲座 ${i}`,
        language: "zh",
        segments: [{ startMs: 0, endMs: 4_000, text: "说到焦虑。" }],
      });
    }
    const page = await search({ limit: 10 });
    const [first] = page.text.split("\n");
    expect(first).toStartWith("「焦虑」共 55 处命中，涉及 50 个以上视频：");
    expect(first).toEndWith("，等另外 35 个以上的视频。");
    expect(page.text).toContain("，等另外 25 个以上的视频。");
  });

  test("following next_cursor reaches every match exactly once", async () => {
    const course = await said("1", "一门讲学习方法的长课", 30);
    const talk = await said("2", "访谈", 4);
    const lecture = await said("3", "讲座", 1);
    const seen = new Map<string, number[]>();
    let cursor: string | undefined;
    for (let pages = 0; pages < 10; pages++) {
      const page = await search({ limit: 7, ...(cursor ? { cursor } : {}) });
      for (const hit of page.structured.hits) {
        seen.set(hit.video_id, [...(seen.get(hit.video_id) ?? []), ...hit.matched_seconds]);
      }
      cursor = page.structured.next_cursor ?? undefined;
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
    const minutes = (n: number) => Array.from({ length: n }, (_, i) => i * 60);
    expect(seen.get(course)?.sort((a, b) => a - b)).toEqual(minutes(30));
    expect(seen.get(talk)?.sort((a, b) => a - b)).toEqual(minutes(4));
    expect(seen.get(lecture)).toEqual([0]);
  });

  test("a cursor from another search, or from before an update, says to start over", async () => {
    await said("1", "访谈", 4);
    const stale = Buffer.from(JSON.stringify({ scope: "older", offset: 3 })).toString("base64url");
    const said_ = await search({ cursor: stale }).then(
      () => "answered",
      (error: Error) => error.message,
    );
    expect(said_).toContain("cursor 无效");
    expect(said_).toContain("去掉 cursor");
  });
});

test("within one video the answer is as it was: no counts across the library", async () => {
  const course = await said("1", "一门讲学习方法的长课", 30);
  await said("2", "访谈", 4);
  const page = await search({ video_id: course, limit: 10 });
  expect(page.text.split("\n")[0]).toBe("「焦虑」共 30 处命中；本页 10 个结果（重叠原文已合并）。");
  expect(page.text).not.toContain("涉及");
  expect(headings(page.text)).toEqual(["### 一门讲学习方法的长课"]);
  expect(page.structured.videos).toBeUndefined();
  expect(page.text.split("\n").at(-1)).toStartWith("未完：next_cursor=");
});

test("a library that does not count its videos still gets one section per video", async () => {
  const lines = (n: number) => fakeSegments(n, (i) => (i % 3 === 0 ? `焦虑 ${i}` : `别的 ${i}`));
  const fake: ToolContext = {
    library: fakeLibrary([
      fakeVideo("alice", "v1", { title: "甲" }, lines(9)),
      fakeVideo("alice", "v2", { title: "乙" }, lines(4)),
    ]),
    uploadLinks: noUploadLinks,
    pipeline: fakePipeline(),
    userId: "alice",
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  };
  const page = await toolHandlers.search_videos(
    fake,
    mcpTools.search_videos.input.parse({ query: "焦虑" }),
  );
  expect(page.text.split("\n").slice(0, 2)).toEqual([
    "「焦虑」共 5 处命中。",
    "本页 5 处，来自其中 2 个视频（各视频轮流列出，命中多的在前；重叠的原文已合并）。",
  ]);
  expect(headings(page.text)).toEqual(["### 甲（本页 3 处）", "### 乙（本页 2 处）"]);
  expect(page.structured.videos).toBeUndefined();
});
