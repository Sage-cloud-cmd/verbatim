import { afterEach, beforeEach, expect, test } from "bun:test";
import { DomainError } from "@verbatim/core";
import { saveTranscript, user } from "@verbatim/db";
import { testServer } from "../testing";

let server: ReturnType<typeof testServer>;
beforeEach(() => {
  server = testServer();
  for (const id of ["alice", "bob"]) {
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  }
});
afterEach(() => server.cleanup());

async function add(owner: string, suffix: string, title: string, completed: number) {
  const { video } = await server.library.importFromExtension(owner, {
    kind: "subtitles",
    pageUrl: `https://www.bilibili.com/video/BV1ab411c7d${suffix}`,
    title,
    language: "zh",
    segments: [
      { startMs: 0, endMs: 1000, text: "开场介绍", speaker: 0 },
      { startMs: 10000, endMs: 12000, text: "学习焦虑要具体分析", speaker: 1 },
      { startMs: 20000, endMs: 22000, text: "接下来谈方法", speaker: 0 },
    ],
  });
  server.db.$client.run("UPDATE transcripts SET updated_at = ? WHERE video_id = ?", [
    completed,
    video.id,
  ]);
  return video.id;
}

test("completed ordering and filters apply before pagination and bind the continuation", async () => {
  const first = await add("alice", "1", "访谈 #教育", 3000);
  const second = await add("alice", "2", "访谈 #教育", 2000);
  const excluded = await add("alice", "3", "别的主题 #其他", 4000);
  await add("bob", "4", "访谈 #教育", 5000);
  server.db.$client.run("UPDATE videos SET created_at = ? WHERE id = ?", [100, first]);
  server.db.$client.run("UPDATE videos SET created_at = ? WHERE id = ?", [200, second]);
  const query = {
    limit: 1,
    sort: "recent_transcript" as const,
    category: "#教育",
    platform: "bilibili" as const,
    transcriptState: "ready" as const,
  };
  const page = await server.library.listVideos("alice", query);
  const next = await server.library.listVideos("alice", {
    ...query,
    cursor: page.nextCursor ?? undefined,
  });
  const mismatch = await server.library
    .listVideos("alice", { ...query, category: "#其他", cursor: page.nextCursor ?? undefined })
    .catch((e: unknown) => (e instanceof DomainError ? e.code : "unexpected"));
  const dates = await server.library.listVideos("alice", {
    limit: 10,
    dateField: "transcribed" as const,
    after: "1970-01-01T00:00:02.500Z",
    before: "1970-01-01T00:00:04.000Z",
  });
  expect({
    ids: [page.items[0]?.id, next.items[0]?.id],
    total: page.total,
    end: next.nextCursor,
    mismatch,
    dates: dates.items.map((v) => v.id),
    excluded: page.items.some((v) => v.id === excluded),
  }).toEqual({
    ids: [first, second],
    total: 2,
    end: null,
    mismatch: "validation_failed",
    dates: [first],
    excluded: false,
  });
});

test("scoped search pages evidence instead of losing it to title matches", async () => {
  const own = await add("alice", "1", "学习焦虑", 1000);
  const other = await add("alice", "2", "学习焦虑", 2000);
  const foreign = await add("bob", "3", "学习焦虑", 3000);
  const query = { q: "学习焦虑", limit: 1, videoId: own };
  const page = await server.library.search("alice", query);
  const next = await server.library.search("alice", {
    ...query,
    cursor: page.nextCursor ?? undefined,
  });
  const mismatch = await server.library
    .search("alice", { ...query, videoId: other, cursor: page.nextCursor ?? undefined })
    .catch((e: unknown) => (e instanceof DomainError ? e.code : "unexpected"));
  const errors = [];
  for (const videoId of [foreign, "missing"])
    errors.push(
      await server.library
        .search("alice", { ...query, videoId })
        .catch((e: unknown) => (e instanceof DomainError ? e.code : "unexpected")),
    );
  expect({
    ids: [...page.hits, ...next.hits].map((h) => h.videoId),
    matches: [page.hits[0]?.match, next.hits[0]?.match],
    total: page.total,
    end: next.nextCursor,
    mismatch,
    errors,
  }).toEqual({
    ids: [own, own],
    matches: ["transcript", "title"],
    total: 2,
    end: null,
    mismatch: "validation_failed",
    errors: ["not_found", "not_found"],
  });
});

test("transcript pages pin the saved revision", async () => {
  const id = await add("alice", "1", "访谈", 1000);
  const first = await server.library.transcript("alice", id, { limit: 1, expectedRevision: 1 });
  saveTranscript(server.db, id, {
    origin: "platform_subtitles",
    engine: null,
    language: "zh",
    segments: [{ startMs: 0, endMs: 1000, text: "新版" }],
  });
  const stale = await server.library
    .transcript("alice", id, {
      limit: 1,
      cursor: first.nextCursor ?? undefined,
      expectedRevision: 1,
    })
    .catch((e: unknown) => (e instanceof DomainError ? e.code : "unexpected"));
  expect({ revision: first.revision, stale }).toEqual({ revision: 1, stale: "conflict" });
});

test("legacy cursor compatibility still requires an anchor owned by the requesting user", async () => {
  const id = await add("alice", "1", "访谈", 1000);
  await add("bob", "2", "自己的视频", 2000);
  const page = await server.library.listVideos("alice", { limit: 1 });
  const created = Date.parse(page.items[0]?.createdAt ?? "");
  const cursor = Buffer.from(
    JSON.stringify({ s: "newest", p: created, c: created, i: id }),
  ).toString("base64url");
  const result = await server.library
    .listVideos("bob", { limit: 1, cursor })
    .catch((e: unknown) => (e instanceof DomainError ? e.code : "unexpected"));
  expect(result).toBe("validation_failed");
});
