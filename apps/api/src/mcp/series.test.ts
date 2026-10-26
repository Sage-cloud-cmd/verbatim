import { afterEach, beforeEach, expect, test } from "bun:test";
import { series, user, writeGeneratedNotes } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "../testing";
import { fakeTokens } from "./fake-library";
import { dbPipeline, mcpEndpoint } from "./index";
import { notesHeadings } from "./series";

let server: ReturnType<typeof testServer>;
let handle: ReturnType<typeof mcpEndpoint>;
beforeEach(() => {
  server = testServer({
    platforms: fakePlatforms({
      async bilibiliParts() {
        return {
          title: "Codex 课",
          parts: [1, 2, 3].map((p) => ({ p, name: `第${p}节`, durationMs: 60_000 })),
        };
      },
    }),
    limits: { maxActiveJobsPerUser: 10 },
  });
  for (const id of ["alice", "bob"])
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  handle = mcpEndpoint({
    library: server.library,
    tokens: fakeTokens({ a: "alice", b: "bob" }),
    uploadLinks: server.uploadLinks.owner,
    pipeline: dbPipeline(server.db),
    publicOrigin: "https://v.example.test",
    defaultWaitSeconds: 0,
  });
});
afterEach(() => server.cleanup());

async function call(name: string, args: Record<string, unknown>, token = "a") {
  const response = await handle(
    new Request("https://v.example.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  const body = (await response.json()) as {
    result?: {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
      content: { text: string }[];
    };
  };
  return body.result;
}

/** A video of three parts, all handed over; returns the parts' ids in order and the series id. */
async function course() {
  const handed = await server.library.importBilibiliParts(
    "alice",
    "https://www.bilibili.com/video/BV1ab411c7de?p=2",
  );
  const ids = handed.parts.map((part) => part.video?.id ?? "");
  return { ids, seriesId: handed.parts[0]?.video?.series?.id ?? "" };
}

const NOTES = [
  "# 第2节",
  "导语。",
  "## 先固定三个变量 [00:15 ~ 01:42]",
  "```",
  "## 不是标题 [00:01 ~ 00:02]",
  "```",
  "## 冲煮四步 [01:42 ~ 03:12]",
  "### 小点 [02:00]",
  "## 总结",
].join("\n");

test("the headings a part's notes are listed by are its sections with their times", () => {
  expect(notesHeadings(NOTES)).toEqual([
    "先固定三个变量 [00:15 ~ 01:42]",
    "冲煮四步 [01:42 ~ 03:12]",
  ]);
});

test("get_series gives the parts in order with their headings, and another person's series is not there", async () => {
  const { ids, seriesId } = await course();
  writeGeneratedNotes(server.db, {
    videoId: ids[1] ?? "",
    markdown: NOTES,
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  const result = await call("get_series", { series_id: seriesId });
  expect(result?.isError).toBeFalsy();
  const data = result?.structuredContent as {
    title: string;
    parts_total: number;
    detail_url: string;
    parts: { video_id: string; index: number; headings: string[] }[];
    overview: { state: string };
    truncated: boolean;
  };
  expect(data.title).toBe("Codex 课");
  expect(data.parts_total).toBe(3);
  expect(data.detail_url).toBe(`https://v.example.test/series/${seriesId}`);
  expect(data.parts.map((part) => [part.index, part.video_id])).toEqual(
    ids.map((id, i) => [i + 1, id]),
  );
  expect(data.parts[1]?.headings).toHaveLength(2);
  expect(data.overview.state).toBe("none");
  expect(data.truncated).toBe(false);

  const bob = await call("get_series", { series_id: seriesId }, "b");
  expect(bob?.isError).toBe(true);
  expect(await call("get_series", { series_id: "missing" }, "b")).toEqual(bob);
});

test("get_series keeps the overview within max_chars and says when it cut it", async () => {
  const { seriesId } = await course();
  server.db
    .update(series)
    .set({ overviewMarkdown: "概".repeat(5_000) })
    .run();
  const data = (await call("get_series", { series_id: seriesId, max_chars: 1_000 }))
    ?.structuredContent as { overview: { markdown: string }; truncated: boolean };
  expect(data.overview.markdown.length).toBeLessThanOrEqual(1_000);
  expect(data.truncated).toBe(true);
});

test("list_videos with series_id lists that series' parts in their order, page by page", async () => {
  const { ids, seriesId } = await course();
  const first = await call("list_videos", { series_id: seriesId, limit: 2, sort: "newest" });
  const page = first?.structuredContent as {
    videos: { video_id: string; series: Record<string, unknown> }[];
    next_cursor: string | null;
    total: number;
  };
  expect(page.total).toBe(3);
  expect(page.videos.map((video) => video.video_id)).toEqual(ids.slice(0, 2));
  expect(page.videos[1]?.series).toEqual({
    series_id: seriesId,
    title: "Codex 课",
    index: 2,
    total: 3,
  });
  const rest = await call("list_videos", {
    series_id: seriesId,
    limit: 2,
    cursor: page.next_cursor,
  });
  expect(
    ((rest?.structuredContent ?? {}) as { videos: { video_id: string }[] }).videos.map(
      (v) => v.video_id,
    ),
  ).toEqual(ids.slice(2));
  // A cursor goes on only with the filters it was made with.
  const filtered = await call("list_videos", {
    series_id: seriesId,
    limit: 2,
    transcript_state: "queued",
    cursor: page.next_cursor,
  });
  expect(filtered?.isError).toBe(true);
  // A cursor of the whole library's list does not go on in a series.
  const library = await call("list_videos", { limit: 1 });
  const cursor = ((library?.structuredContent ?? {}) as { next_cursor: string }).next_cursor;
  expect((await call("list_videos", { series_id: seriesId, cursor }))?.isError).toBe(true);
  expect((await call("list_videos", { series_id: seriesId }, "b"))?.isError).toBe(true);
});

test("a part's context says which series it is in", async () => {
  const { ids, seriesId } = await course();
  const result = await call("get_video_context", { video_id: ids[2] });
  expect(
    ((result?.structuredContent ?? {}) as { video: { series: { series_id: string } } }).video.series
      .series_id,
  ).toBe(seriesId);
  expect(result?.content[0]?.text).toContain("get_series");
});
