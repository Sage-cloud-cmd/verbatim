import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ImportRequest, LibraryItem, SeriesInput } from "@verbatim/contract";
import { DomainError, type Platforms } from "@verbatim/core";
import {
  insertVideo,
  providerSettings,
  recordTranscript,
  series,
  user,
  videos,
  writeGeneratedNotes,
} from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "../testing";
import { exportSeries } from "./export";
import { groupLegacySeries, refreshBilibiliSeries } from "./series-backfill";

let server: ReturnType<typeof testServer>;

/** Bilibili lists three parts for every video, unless a test says otherwise. */
const PARTS: Platforms["bilibiliParts"] = async () => ({
  title: "Codex 课 #AI",
  parts: [
    { p: 1, name: "第一节", durationMs: 60_000 },
    { p: 2, name: "第二节", durationMs: 120_000 },
    { p: 3, name: "第三节", durationMs: 30_000 },
  ],
});

function start(bilibiliParts: Platforms["bilibiliParts"] = PARTS) {
  server = testServer({
    platforms: fakePlatforms({ bilibiliParts }),
    limits: { maxActiveJobsPerUser: 50 },
  });
  for (const id of ["alice", "bob"]) {
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  }
}

beforeEach(() => start());
afterEach(() => server.cleanup());

const BV = "https://www.bilibili.com/video/BV1ab411c7de";
const XIAOE_LESSON = (n: number) =>
  `https://appabcdef12.h5.xet.pomoho.com/p/course/video/v_lesson${String(n).padStart(4, "0")}`;
const COURSE: SeriesInput = {
  key: "xiaoe:appabcdef12:course_1",
  title: "大模型应用开发实战",
  index: 1,
  total: 3,
  url: "https://appabcdef12.h5.xet.pomoho.com/p/course/column/p_course_1",
};

function lesson(n: number, course: SeriesInput | null = { ...COURSE, index: n }) {
  return {
    kind: "media",
    pageUrl: XIAOE_LESSON(n),
    title: `第 ${n} 讲 #大模型`,
    mediaUrl: `https://v-vod-k.xiaoeknow.com/lesson${n}.mp3`,
    ...(course ? { series: course } : {}),
  } satisfies ImportRequest;
}

function subtitlesOf(pageUrl: string, title: string): ImportRequest {
  return {
    kind: "subtitles",
    pageUrl,
    title,
    language: "zh",
    segments: [{ startMs: 0, endMs: 2_000, text: `${title} 的原文` }],
  };
}

function seriesRows() {
  return server.db.select().from(series).all();
}

function notesFor(videoId: string, markdown = "## 要点 [00:00 ~ 00:02]\n内容") {
  writeGeneratedNotes(server.db, {
    videoId,
    markdown,
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
}

function giveLlm(userId: string) {
  server.db
    .insert(providerSettings)
    .values({
      userId,
      slot: "llm",
      provider: "siliconflow",
      baseUrl: null,
      model: "m",
      apiKeyCipher: "unused-here",
      keyHint: "",
      updatedAt: new Date(),
    })
    .run();
}

async function codeOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return "no error";
}

// ---------------------------------------------------------------- belonging

test("every part handed over at once is in the video's series, at its part, under its real title", async () => {
  const handed = await server.library.importBilibiliParts("alice", `${BV}?p=2`);
  const [row, ...others] = seriesRows();
  expect(others).toEqual([]);
  expect(row).toMatchObject({
    userId: "alice",
    platform: "bilibili",
    sourceKey: "bilibili:bv1ab411c7de",
    title: "Codex 课",
    sourceTitle: "Codex 课 #AI",
    partsTotal: 3,
    sourceUrl: BV,
  });
  expect(handed.parts.map((part) => part.video?.series)).toEqual(
    [1, 2, 3].map((index) => ({ id: row?.id ?? "", title: "Codex 课", index, total: 3 })),
  );
});

test("a part added on its own joins its series when the video's parts are listed", async () => {
  const { video } = await server.library.submit("alice", { kind: "url", url: `${BV}?p=3` });
  expect(video.series).toBeNull();
  await server.library.bilibiliParts("alice", BV);
  const again = await server.library.getVideo("alice", video.id);
  expect(again.series).toMatchObject({ index: 3, total: 3 });
});

test("a part's subtitles from the extension find its series afterwards; a lone video gets none", async () => {
  const { video } = await server.library.importFromExtension(
    "alice",
    subtitlesOf(`${BV}?p=2`, "第二节 #AI"),
  );
  await server.library.settled();
  expect((await server.library.getVideo("alice", video.id)).series).toMatchObject({ index: 2 });

  server.cleanup();
  start(async () => ({ title: "单集", parts: [{ p: 1, name: "", durationMs: 1_000 }] }));
  await server.library.importFromExtension("alice", subtitlesOf(BV, "单集"));
  await server.library.settled();
  expect(seriesRows()).toEqual([]);
});

test("a lesson handed over with its course is in that course, and again in its new place when handed over again", async () => {
  const first = await server.library.importFromExtension("alice", lesson(1));
  expect(first.video.series).toMatchObject({ title: COURSE.title, index: 1, total: 3 });
  // The same lesson again, the course reordered and grown: no second video, its place follows.
  const again = await server.library.importFromExtension("alice", {
    ...lesson(1),
    series: { ...COURSE, index: 2, total: 4, title: "大模型应用开发实战（新版）" },
  });
  expect(again.reused).toBe(true);
  expect(again.video.series).toEqual({
    id: first.video.series?.id ?? "",
    title: "大模型应用开发实战",
    index: 2,
    total: 4,
  });
  expect(seriesRows()).toHaveLength(1);
});

test("a course named for another platform than the lesson's own is ignored, not refused", async () => {
  const wrong = { ...COURSE, key: "xuecheng:book_1:course_1" };
  const { video } = await server.library.importFromExtension("alice", lesson(1, wrong));
  expect(video.series).toBeNull();
  expect(seriesRows()).toEqual([]);
});

// ---------------------------------------------------------------- videos from before series

function oldVideo(
  userId: string,
  fields: { platform: "bilibili" | "xiaoe" | "xuecheng"; key: string; title: string; at: number },
) {
  return insertVideo(server.db, {
    id: `v${fields.at}`,
    userId,
    platform: fields.platform,
    sourceKey: fields.key,
    sourceUrl:
      fields.platform === "bilibili"
        ? `https://www.bilibili.com/video/BV1ab411c7de?p=${fields.key.split(":p")[1]}`
        : null,
    title: fields.title,
    createdAt: new Date(fields.at),
    updatedAt: new Date(fields.at),
  });
}

test("old Bilibili parts are grouped under a guessed title, then Bilibili's own; running it again changes nothing", async () => {
  const key = (p: number) => `bilibili:bv1ab411c7de:p${p}`;
  oldVideo("alice", { platform: "bilibili", key: key(2), title: "第二节 #Codex课", at: 2 });
  oldVideo("alice", { platform: "bilibili", key: key(1), title: "第一节 #Codex课", at: 1 });
  // A video of one part, and the same parts of another person's, stay apart.
  oldVideo("alice", {
    platform: "bilibili",
    key: "bilibili:bv1zz411c7de:p1",
    title: "单集",
    at: 3,
  });
  oldVideo("bob", { platform: "bilibili", key: key(3), title: "第三节 #Codex课", at: 4 });

  groupLegacySeries(server.db);
  groupLegacySeries(server.db);
  const owned = (userId: string) => seriesRows().filter((row) => row.userId === userId);
  expect(owned("alice").map((row) => [row.title, row.partsTotal])).toEqual([["Codex课", null]]);
  expect(owned("bob").map((row) => row.title)).toEqual(["Codex课"]);
  const places = server.db
    .select()
    .from(videos)
    .all()
    .map((video) => [video.id, video.seriesIndex]);
  expect(places).toEqual([
    ["v2", 2],
    ["v1", 1],
    ["v3", null],
    ["v4", 3],
  ]);

  const asked: string[] = [];
  await refreshBilibiliSeries(
    server.db,
    {
      async bilibiliParts(source) {
        asked.push(source.canonicalUrl);
        if (asked.length > 1) throw new Error("gone");
        return PARTS(source, new AbortController().signal);
      },
    },
    new AbortController().signal,
    0,
  );
  expect(asked).toEqual([BV, BV]);
  // The one Bilibili answered for has its real title and size; the other keeps its guess.
  expect(seriesRows().map((row) => [row.userId, row.title, row.partsTotal])).toEqual([
    ["alice", "Codex 课", 3],
    ["bob", "Codex课", null],
  ]);
});

test("old lessons sharing a tag become one series in the order added; the course handed over later takes it over", async () => {
  for (const n of [1, 2]) {
    await server.library.importFromExtension("alice", lesson(n, null));
    await Bun.sleep(3);
  }
  // One lesson of another course has its tag alone, and stays on its own.
  await server.library.importFromExtension("alice", {
    ...lesson(3, null),
    title: "别的课 #独一门",
  });
  groupLegacySeries(server.db);
  const [legacy, ...more] = seriesRows();
  expect(more).toEqual([]);
  expect(legacy).toMatchObject({ sourceKey: "legacy:xiaoe:大模型", title: "大模型" });
  const listed = await server.library.listVideos("alice", { limit: 10, sort: "oldest" });
  expect(listed.items.map((video) => video.series?.index ?? null)).toEqual([1, 2, null]);

  // The course comes again with its own key: the same series, renamed, no second one.
  await server.library.importFromExtension("alice", lesson(2));
  expect(seriesRows()).toEqual([
    expect.objectContaining({ id: legacy?.id, sourceKey: COURSE.key, title: COURSE.title }),
  ]);
});

test("lessons in a series are not counted or listed under their hashtag; a lesson on its own is", async () => {
  await server.library.importFromExtension("alice", lesson(1));
  await server.library.importFromExtension("alice", lesson(2));
  const { video: alone } = await server.library.importFromExtension("alice", lesson(3, null));
  const categories = await server.library.libraryCategories("alice");
  expect(categories).toMatchObject({ total: 3, untagged: 0, tags: [{ tag: "#大模型", count: 1 }] });
  const listed = await server.library.listVideos("alice", {
    limit: 10,
    sort: "newest",
    category: "#大模型",
  });
  expect(listed.items.map((video) => video.id)).toEqual([alone.id]);
});

// ---------------------------------------------------------------- names

test("a series goes by the head of the source's title until renamed; a rename outlasts the source; an empty name goes back", async () => {
  let sourceTitle = "Codex 课：从入门到精通 #AI";
  start(async (source, signal) => ({ ...(await PARTS(source, signal)), title: sourceTitle }));
  await server.library.importBilibiliParts("alice", BV);
  const id = seriesRows()[0]?.id ?? "";
  expect((await server.library.getSeries("alice", id)).series).toMatchObject({
    title: "Codex 课",
    sourceTitle: "Codex 课：从入门到精通 #AI",
    titleEdited: false,
  });

  const renamed = await server.library.renameSeries("alice", id, "  我的 Codex  ");
  expect(renamed).toMatchObject({ id, title: "我的 Codex", titleEdited: true });
  sourceTitle = "Codex 新课：全流程 #AI";
  await server.library.importBilibiliParts("alice", BV);
  expect(seriesRows()).toEqual([
    expect.objectContaining({ title: "我的 Codex", sourceTitle, titleEdited: true }),
  ]);
  const listed = await server.library.listVideos("alice", { limit: 10, sort: "newest" });
  expect(listed.items.map((video) => video.series?.title)).toEqual(Array(3).fill("我的 Codex"));

  const back = await server.library.renameSeries("alice", id, "   ");
  expect(back).toMatchObject({ title: "Codex 新课", sourceTitle, titleEdited: false });
  sourceTitle = "Codex 第三版：更新 #AI";
  await server.library.importBilibiliParts("alice", BV);
  expect(seriesRows()[0]).toMatchObject({ title: "Codex 第三版", sourceTitle });
});

test("series from before short names go by the short name once the API starts, and only once", () => {
  const at = new Date(0);
  const old = "AI agent + Codex：自动化生成视频全流程实战分享！#AIagentCodex";
  server.db
    .insert(series)
    .values([
      {
        id: "s1",
        userId: "alice",
        platform: "bilibili",
        sourceKey: "bilibili:bv1",
        title: old,
        createdAt: at,
        updatedAt: at,
      },
      {
        id: "s2",
        userId: "alice",
        platform: "xiaoe",
        sourceKey: "legacy:xiaoe:大模型",
        title: "大模型",
        createdAt: at,
        updatedAt: at,
      },
    ])
    .run();
  groupLegacySeries(server.db);
  const once = seriesRows().map((row) => [row.id, row.title, row.sourceTitle, row.titleEdited]);
  expect(once).toEqual([
    ["s1", "AI agent + Codex", old, false],
    ["s2", "大模型", "大模型", false],
  ]);
  groupLegacySeries(server.db);
  expect(seriesRows().map((row) => [row.id, row.title, row.sourceTitle, row.titleEdited])).toEqual(
    once,
  );
});

// ---------------------------------------------------------------- the library page's list

async function threeParts() {
  const handed = await server.library.importBilibiliParts("alice", BV);
  return handed.parts.map((part) => part.video?.id ?? "");
}

const kinds = (items: LibraryItem[]) =>
  items.map((item) => (item.kind === "series" ? `series:${item.series.title}` : item.video.title));

test("a series' parts fold into one item that sorts as its parts do; 处理中 lists the very parts", async () => {
  const parts = await threeParts();
  await Bun.sleep(5);
  const { video: alone } = await server.library.submit("alice", {
    kind: "url",
    url: "https://www.bilibili.com/video/BV1zz411c7de",
  });
  const items = await server.library.listLibraryItems("alice", {
    limit: 10,
    sort: "newest",
    dateField: "added",
  });
  expect(items.total).toBe(2);
  // The single video came last, so it is the newest; the series has three parts.
  expect(kinds(items.items)).toEqual([alone.title, "series:Codex 课"]);
  const folded = items.items[1];
  expect(folded?.kind === "series" && folded.series.parts).toEqual({
    inLibrary: 3,
    ready: 0,
    active: 3,
    failed: 0,
  });
  expect(folded?.kind === "series" && folded.series.durationMs).toBe(210_000);

  const longest = await server.library.listLibraryItems("alice", {
    limit: 10,
    sort: "longest",
    dateField: "added",
  });
  expect(kinds(longest.items)[0]).toBe("series:Codex 课");

  const active = await server.library.listLibraryItems("alice", {
    limit: 10,
    sort: "newest",
    dateField: "added",
    category: "active",
  });
  expect(active.total).toBe(4);
  expect(active.items.every((item) => item.kind === "video")).toBe(true);
  expect(parts).toHaveLength(3);
});

test("a filter shows a series when any part matches; pages go on from their cursor and only in their own list", async () => {
  await threeParts();
  for (const n of [1, 2, 3, 4]) {
    await server.library.submit("alice", {
      kind: "url",
      url: `https://www.bilibili.com/video/BV1zz411c7d${n}`,
    });
  }
  const query = { limit: 2, sort: "oldest" as const, dateField: "added" as const };
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await server.library.listLibraryItems("alice", { ...query, cursor });
    expect(page.total).toBe(5);
    seen.push(...kinds(page.items));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen[0]).toBe("series:Codex 课");
  expect(new Set(seen).size).toBe(5);

  const videosCursor = (await server.library.listVideos("alice", query)).nextCursor ?? "";
  expect(
    await codeOf(() =>
      server.library.listLibraryItems("alice", { ...query, cursor: videosCursor }),
    ),
  ).toBe("validation_failed");

  // A series' parts are under their series, not under its hashtag: an old link to it lists nothing.
  const tagged = await server.library.listLibraryItems("alice", { ...query, category: "#Codex课" });
  expect(tagged.items).toEqual([]);
});

// ---------------------------------------------------------------- a series

test("another person's series is exactly like a missing one", async () => {
  await threeParts();
  const id = seriesRows()[0]?.id ?? "";
  for (const work of [
    () => server.library.getSeries("bob", id),
    () => server.library.regenerateSeriesOverview("bob", id),
    () => server.library.renameSeries("bob", id, "别人的名字"),
    async () => exportSeries(server.db, "bob", id, "md"),
  ]) {
    expect(await codeOf(work)).toBe("not_found");
  }
  expect(await codeOf(() => server.library.getSeries("alice", "missing"))).toBe("not_found");
});

test("a series lists its parts in order with their notes, and its overview as it stands", async () => {
  const parts = await threeParts();
  const second = parts[1] ?? "";
  recordTranscript(
    server.db,
    (await server.library.getVideo("alice", second)) as never,
    {
      origin: "asr",
      engine: null,
      language: "zh",
      segments: [{ startMs: 0, endMs: 1_000, text: "一" }],
    },
    5,
  );
  notesFor(second);
  const id = seriesRows()[0]?.id ?? "";
  const detail = await server.library.getSeries("alice", id);
  expect(detail.parts.map((part) => [part.index, part.video.id])).toEqual(
    parts.map((videoId, i) => [i + 1, videoId]),
  );
  expect(detail.parts.map((part) => part.notes?.revision ?? null)).toEqual([null, 1, null]);
  // No note-writing model: there is nothing to write the overview with, and it says so.
  expect(detail.overview).toMatchObject({ state: "none", error: expect.any(String) });
});

test("an overview is asked for right away only when a part has notes, and shows as waiting", async () => {
  const parts = await threeParts();
  const id = seriesRows()[0]?.id ?? "";
  giveLlm("alice");
  expect(await codeOf(() => server.library.regenerateSeriesOverview("alice", id))).toBe("conflict");
  notesFor(parts[0] ?? "");
  // Even an overview written from the notes as they are now is to be written again.
  server.db
    .update(series)
    .set({ overviewMarkdown: "概览", overviewSources: JSON.stringify({ [parts[0] ?? ""]: 1 }) })
    .run();
  expect((await server.library.getSeries("alice", id)).overview.state).toBe("ready");
  const overview = await server.library.regenerateSeriesOverview("alice", id);
  expect(overview.state).toBe("waiting");
  expect(seriesRows()[0]?.overviewWantedAt?.getTime()).toBe(0);
});

test("editing a part's notes asks for the overview again", async () => {
  const parts = await threeParts();
  const first = parts[0] ?? "";
  notesFor(first);
  expect(seriesRows()[0]?.overviewWantedAt).toBeNull();
  await server.library.editNotes("alice", first, { markdown: "改过", baseRevision: 1 });
  expect(seriesRows()[0]?.overviewWantedAt).not.toBeNull();
});

test("deleting a part with notes asks for the overview again; deleting the last part deletes the series", async () => {
  const parts = await threeParts();
  const [first = "", second = "", third = ""] = parts;
  await server.library.remove("alice", first);
  expect(seriesRows()[0]?.overviewWantedAt).toBeNull();
  notesFor(second);
  await server.library.remove("alice", second);
  expect(seriesRows()[0]?.overviewWantedAt).not.toBeNull();
  await server.library.remove("alice", third);
  expect(seriesRows()).toEqual([]);
});

test("a series exports its parts' transcripts in order, each under its own title", async () => {
  for (const p of [3, 1]) {
    await server.library.importFromExtension(
      "alice",
      subtitlesOf(`${BV}?p=${p}`, `第${p}节内容 #AI`),
    );
  }
  await server.library.settled();
  const id = seriesRows()[0]?.id ?? "";
  const md = exportSeries(server.db, "alice", id, "md").body as string;
  expect(md.startsWith("# Codex 课\n")).toBe(true);
  expect(md.indexOf("## 第 1 节 · 第1节内容")).toBeGreaterThan(0);
  expect(md.indexOf("## 第 1 节")).toBeLessThan(md.indexOf("## 第 3 节 · 第3节内容"));
  const srt = exportSeries(server.db, "alice", id, "srt").body as string;
  expect(srt.split("\n\n").map((cue) => cue.split("\n")[0])).toEqual(["1", "2"]);
  expect(srt.indexOf("第1节内容")).toBeLessThan(srt.indexOf("第3节内容"));
});

test("a series without any transcript has nothing to export", async () => {
  await threeParts();
  const id = seriesRows()[0]?.id ?? "";
  expect(await codeOf(async () => exportSeries(server.db, "alice", id, "txt"))).toBe("conflict");
});

test("search results say which series each match is in", async () => {
  await server.library.importFromExtension("alice", subtitlesOf(`${BV}?p=2`, "梯度下降 #AI"));
  await server.library.importFromExtension(
    "alice",
    subtitlesOf("https://www.youtube.com/watch?v=abcdefghijk", "梯度下降入门"),
  );
  await server.library.settled();
  const result = await server.library.search("alice", { q: "梯度下降", limit: 10 });
  expect(result.hits.map((hit) => [hit.title, hit.series?.index ?? null]).sort()).toEqual(
    [
      ["梯度下降 #AI", 2],
      ["梯度下降 #AI", 2],
      ["梯度下降入门", null],
      ["梯度下降入门", null],
    ].sort(),
  );
});

test("the series routes answer within the contract, for their owner only", async () => {
  const me = await server.signedIn();
  const other = await server.signedIn();
  for (const p of [1, 2]) {
    await server.library.importFromExtension(me.id, subtitlesOf(`${BV}?p=${p}`, `第${p}节 #AI`));
  }
  await server.library.settled();
  const items = await server.request("/api/library/items?limit=10", { cookie: me.cookie });
  expect(items.status).toBe(200);
  const listed = (await items.json()) as { items: LibraryItem[] };
  const folded = listed.items[0];
  const id = folded?.kind === "series" ? folded.series.id : "";
  expect(listed.items).toHaveLength(1);
  const answers = await Promise.all(
    [`/api/series/${id}`, `/api/series/${id}/export?format=md`].map((path) =>
      server.request(path, { cookie: me.cookie }),
    ),
  );
  expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
  const overview = await server.request(`/api/series/${id}/overview`, {
    method: "POST",
    cookie: me.cookie,
  });
  // No part has notes yet.
  expect(overview.status).toBe(409);
  const theirs = await server.request(`/api/series/${id}`, { cookie: other.cookie });
  expect(theirs.status).toBe(404);
});
