import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ImportRequest } from "@verbatim/contract";
import { DomainError, type Library } from "@verbatim/core";
import {
  claimNextJob,
  enqueueJob,
  finishJob,
  providerSettings,
  recordTranscript,
  reportLive,
  user,
  videos,
  writeGeneratedNotes,
} from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "../testing";

let server: ReturnType<typeof testServer>;
let library: Library;

beforeEach(() => {
  server = testServer({ limits: { maxActiveJobsPerUser: 2 } });
  library = server.library;
  for (const id of ["alice", "bob"]) {
    server.db
      .insert(user)
      .values({ id, name: id, email: `${id}@example.test` })
      .run();
  }
});
afterEach(() => server.cleanup());

const BILI = "https://www.bilibili.com/video/BV1ab411c7de";

function subtitles(pageUrl: string, text = "今天讲机器学习的基本概念"): ImportRequest {
  return {
    kind: "subtitles",
    pageUrl,
    title: "一个视频",
    language: "zh",
    segments: [
      { startMs: 0, endMs: 2_000, text },
      { startMs: 2_000, endMs: 4_000, text: "Gradient descent" },
    ],
  };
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

async function errorOf(work: () => Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await work();
  } catch (error) {
    if (error instanceof DomainError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("expected a DomainError");
}

test("another person's video id behaves exactly like a missing one in every method", async () => {
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  writeGeneratedNotes(server.db, {
    videoId: video.id,
    markdown: "## 概要",
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  const calls: Record<string, (id: string) => Promise<unknown>> = {
    getVideo: (id) => library.getVideo("bob", id),
    rename: (id) => library.rename("bob", id, "mine now"),
    remove: (id) => library.remove("bob", id),
    retry: (id) => library.retry("bob", id),
    transcript: (id) => library.transcript("bob", id, { limit: 10 }),
    notes: (id) => library.notes("bob", id),
    editNotes: (id) => library.editNotes("bob", id, { markdown: "x", baseRevision: 1 }),
    regenerateNotes: (id) => library.regenerateNotes("bob", id),
  };
  for (const [name, call] of Object.entries(calls)) {
    const foreign = await errorOf(() => call(video.id));
    const missing = await errorOf(() => call("no-such-video"));
    expect({ name, ...foreign }).toEqual({ name, ...missing });
    expect(foreign.code).toBe("not_found");
  }
  expect((await library.listVideos("bob", { limit: 30 })).items).toEqual([]);
  expect((await library.search("bob", { q: "机器学习", limit: 20 })).hits).toEqual([]);
  expect(await library.lookup("bob", BILI)).toBeNull();
  // Alice's video is untouched, and Bob adding the same source gets his own copy.
  expect((await library.getVideo("alice", video.id)).title).toBe("一个视频");
  const bobs = await library.submit("bob", { kind: "url", url: BILI });
  expect(bobs).toMatchObject({ reused: false });
  expect(bobs.video.id).not.toBe(video.id);
});

test("the same source returns the existing video; a failed one is queued again", async () => {
  const first = await library.submit("alice", { kind: "url", url: BILI });
  expect(first.reused).toBe(false);
  expect(first.video.transcript).toEqual({ state: "queued", position: 1 });

  const again = await library.submit("alice", { kind: "url", url: `看这个 ${BILI}?p=1 很好` });
  expect(again).toMatchObject({ reused: true, video: { id: first.video.id } });

  const job = claimNextJob(server.db, "w", 60_000);
  finishJob(server.db, job?.id ?? "", "w", {
    state: "failed",
    code: "download_failed",
    detail: null,
  });
  expect((await library.getVideo("alice", first.video.id)).transcript.state).toBe("failed");

  const retried = await library.submit("alice", { kind: "url", url: BILI });
  expect(retried.reused).toBe(true);
  expect(retried.video.transcript).toEqual({ state: "queued", position: 1 });
});

test("more active transcriptions than the per-person limit are refused", async () => {
  await library.submit("alice", { kind: "url", url: BILI });
  await library.submit("alice", { kind: "url", url: "https://cdn.example.test/a.mp3" });
  const refused = await errorOf(() =>
    library.submit("alice", { kind: "url", url: "https://cdn.example.test/b.mp3" }),
  );
  expect(refused.code).toBe("limit_reached");
  expect((await library.submit("bob", { kind: "url", url: BILI })).reused).toBe(false);
});

test("notes edits use optimistic locking", async () => {
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  writeGeneratedNotes(server.db, {
    videoId: video.id,
    markdown: "AI",
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  const saved = await library.editNotes("alice", video.id, { markdown: "mine", baseRevision: 1 });
  expect(saved).toMatchObject({ markdown: "mine", revision: 2, edited: true });
  const stale = await errorOf(() =>
    library.editNotes("alice", video.id, { markdown: "lost update", baseRevision: 1 }),
  );
  expect(stale.code).toBe("conflict");
  expect((await library.notes("alice", video.id)).markdown).toBe("mine");
});

test("edited notes survive a new transcript as stale; regenerate replaces them", async () => {
  giveLlm("alice");
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  expect(video.notes).toEqual({ state: "queued" });
  const notesJob = claimNextJob(server.db, "w", 60_000);
  finishJob(server.db, notesJob?.id ?? "", "w", { state: "succeeded" });
  writeGeneratedNotes(server.db, {
    videoId: video.id,
    markdown: "AI [00:02]",
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  await library.editNotes("alice", video.id, { markdown: "改过的笔记", baseRevision: 1 });

  const row = { id: video.id, userId: "alice" };
  const segments = [{ startMs: 0, endMs: 1_000, text: "新的转录" }];
  const { notesQueued } = recordTranscript(server.db, row, {
    origin: "asr",
    engine: "x/y",
    language: "zh",
    segments,
  });
  expect(notesQueued).toBe(false);
  const after = await library.getVideo("alice", video.id);
  expect(after.notes).toEqual({ state: "ready", edited: true, stale: true });
  expect((await library.notes("alice", video.id)).markdown).toBe("改过的笔记");

  const regenerated = await library.regenerateNotes("alice", video.id);
  expect(regenerated.notes).toEqual({ state: "queued" });
  // Asking again while one is pending does not stack up jobs.
  await library.regenerateNotes("alice", video.id);
  expect(claimNextJob(server.db, "w", 60_000)?.kind).toBe("notes");
  expect(claimNextJob(server.db, "w", 60_000)).toBeNull();
});

test("draft and thinking show only while that person's notes are being generated", async () => {
  giveLlm("alice");
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  const none = { notesDraft: null, notesThinking: null };
  expect(await library.getVideo("alice", video.id)).toMatchObject({
    notes: { state: "queued" },
    ...none,
  });
  const job = claimNextJob(server.db, "w", 60_000);
  expect(job?.kind).toBe("notes");
  const jobId = job?.id ?? "";
  expect(await library.getVideo("alice", video.id)).toMatchObject(none);
  reportLive(server.db, jobId, "w", { draft: "", thinking: "先通读转录" });
  expect(await library.getVideo("alice", video.id)).toMatchObject({
    notes: { state: "generating" },
    notesDraft: null,
    notesThinking: "先通读转录",
  });
  reportLive(server.db, jobId, "w", { draft: "## 概览\n写到一半", thinking: "先通读转录" });
  expect(await library.getVideo("alice", video.id)).toMatchObject({
    notesDraft: "## 概览\n写到一半",
    notesThinking: "先通读转录",
  });
  const foreign = await errorOf(() => library.getVideo("bob", video.id));
  expect(foreign).toEqual(await errorOf(() => library.getVideo("bob", "no-such-video")));
  expect(foreign.code).toBe("not_found");

  // A newer request waiting behind it: the video shows that one, with neither.
  enqueueJob(server.db, { videoId: video.id, userId: "alice", kind: "notes" });
  expect(await library.getVideo("alice", video.id)).toMatchObject({
    notes: { state: "queued" },
    ...none,
  });
});

test("regenerating needs a ready transcript and an LLM", async () => {
  const queued = await library.submit("alice", { kind: "url", url: BILI });
  expect((await errorOf(() => library.regenerateNotes("alice", queued.video.id))).code).toBe(
    "conflict",
  );
  const { video } = await library.importFromExtension(
    "alice",
    subtitles("https://www.youtube.com/watch?v=abc123"),
  );
  expect(video.notes).toEqual({ state: "unconfigured" });
  expect((await errorOf(() => library.regenerateNotes("alice", video.id))).code).toBe("conflict");
});

test("search uses the index for 3+ characters, LIKE below, and treats the query literally", async () => {
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  const search = (q: string) => library.search("alice", { q, limit: 20 });
  expect((await search("机器学")).hits).toEqual([
    {
      videoId: video.id,
      title: "一个视频",
      platform: "bilibili",
      sourceUrl: BILI,
      coverUrl: null,
      match: "transcript",
      startMs: 0,
      snippet: "今天讲机器学习的基本概念",
    },
  ]);
  expect((await search("DESCENT")).hits.map((h) => h.startMs)).toEqual([2_000]);
  expect((await search("概念")).hits.map((h) => h.match)).toEqual(["transcript"]);
  expect((await search("视频")).hits.map((h) => h.match)).toEqual(["title"]);
  expect((await search('"OR 机器')).hits).toEqual([]);
  expect((await search("%")).hits).toEqual([]);
});

test("imports remember where their cover is: the page's, else YouTube's thumbnail", async () => {
  const cover = "https://p3-pc-sign.douyinpic.com/cover.jpeg?x-expires=1&x-signature=abc";
  const media = await library.importFromExtension("alice", {
    kind: "media",
    pageUrl: "https://www.douyin.com/video/7300000000000000002",
    title: "抖音视频",
    mediaUrl: "https://v26.douyinvod.com/audio/abc",
    coverUrl: cover,
  });
  const youtube = await library.importFromExtension(
    "alice",
    subtitles("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
  );
  const coverSource = (id: string) =>
    server.db
      .select()
      .from(videos)
      .all()
      .find((v) => v.id === id)?.coverSource;
  expect(coverSource(media.video.id)).toBe(cover);
  expect(coverSource(youtube.video.id)).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  // Not saved yet: no cover to show until the worker has copied it.
  expect(media.video.coverUrl).toBeNull();
});

test("an extension media import downloads once and never stores the signed URL", async () => {
  const mediaUrl = "https://v26.douyinvod.com/audio/abc?sig=SIGNED-SECRET-123";
  const request: ImportRequest = {
    kind: "media",
    pageUrl: "https://www.douyin.com/video/7300000000000000001",
    title: "抖音视频",
    mediaUrl,
  };
  const expired = await errorOf(() =>
    library.importFromExtension("alice", { ...request, mediaUrl: `${mediaUrl}&expired=1` }),
  );
  expect(expired.code).toBe("unsupported_source");
  // Even an adapter error that quotes the URL does not carry it into the response.
  const leaky = testServer({
    platforms: fakePlatforms({
      async downloadEphemeral(_source, url) {
        throw new Error(`connect failed: ${url}`);
      },
    }),
  });
  leaky.db.insert(user).values({ id: "alice", name: "a", email: "a@example.test" }).run();
  const failed = await errorOf(() => leaky.library.importFromExtension("alice", request));
  leaky.cleanup();
  expect(failed.code).toBe("internal");
  expect(`${expired.message} ${failed.message}`).not.toContain("SIGNED-SECRET");

  const { video, reused } = await library.importFromExtension("alice", request);
  expect(reused).toBe(false);
  expect(video.transcript.state).toBe("queued");
  expect(existsSync(join(server.paths.sources, video.id, "download.mp3"))).toBe(true);
  const dump = Buffer.from(server.db.$client.serialize()).toString("latin1");
  expect(dump).not.toContain("SIGNED-SECRET");

  // Already in the library and not failed: returned untouched, nothing downloaded or queued.
  expect(await library.importFromExtension("alice", request)).toMatchObject({ reused: true });
  expect(claimNextJob(server.db, "w", 60_000)?.videoId).toBe(video.id);
  expect(claimNextJob(server.db, "w", 60_000)).toBeNull();
});

test("retry re-queues a failed or finished upload only while its original file is still there", async () => {
  const at = new Date();
  const id = "upload-video";
  server.db
    .insert(videos)
    .values({ id, userId: "alice", platform: "upload", title: "t", createdAt: at, updatedAt: at })
    .run();
  enqueueJob(server.db, { videoId: id, userId: "alice", kind: "transcribe" });
  const job = claimNextJob(server.db, "w", 60_000);
  finishJob(server.db, job?.id ?? "", "w", { state: "failed", code: "asr_failed", detail: null });
  expect((await errorOf(() => library.retry("alice", id))).code).toBe("conflict");

  mkdirSync(join(server.paths.sources, id), { recursive: true });
  writeFileSync(join(server.paths.sources, id, "talk.mp3"), "bytes");
  expect((await library.retry("alice", id)).transcript).toEqual({ state: "queued", position: 1 });
  expect((await errorOf(() => library.retry("alice", id))).code).toBe("conflict");

  // A finished transcript can be done again (to pick up speakers, say); not while one is running.
  const again = claimNextJob(server.db, "w", 60_000);
  expect((await errorOf(() => library.retry("alice", id))).code).toBe("conflict");
  finishJob(server.db, again?.id ?? "", "w", { state: "succeeded" });
  recordTranscript(
    server.db,
    { id, userId: "alice" },
    {
      origin: "asr",
      engine: null,
      language: null,
      segments: [{ startMs: 0, endMs: 1_000, text: "你好" }],
    },
  );
  expect((await library.retry("alice", id)).transcript).toEqual({ state: "queued", position: 1 });
});

test("categories and orders are worked out over the whole library, and pages follow them", async () => {
  const add = (id: string, title: string, day: number, durationMs: number | null) => {
    const at = new Date(Date.UTC(2026, 9, day));
    server.db
      .insert(videos)
      .values({
        id,
        userId: "alice",
        platform: "upload",
        title,
        durationMs,
        createdAt: at,
        updatedAt: at,
      })
      .run();
  };
  const ready = (id: string) =>
    recordTranscript(
      server.db,
      { id, userId: "alice" },
      {
        origin: "asr",
        engine: null,
        language: null,
        segments: [{ startMs: 0, endMs: 1, text: "字" }],
      },
    );
  add("v1", "贝叶斯 #数学", 1, 100_000);
  add("v2", "力学 #数学 #物理", 2, 300_000);
  add("v3", "组会录音", 3, null);
  add("v4", "读书会", 4, 200_000);
  ready("v1");
  ready("v4");
  enqueueJob(server.db, { videoId: "v3", userId: "alice", kind: "transcribe" });
  const failing = claimNextJob(server.db, "w", 60_000);
  finishJob(server.db, failing?.id ?? "", "w", {
    state: "failed",
    code: "asr_failed",
    detail: null,
  });
  enqueueJob(server.db, { videoId: "v2", userId: "alice", kind: "transcribe" });

  const list = async (query: Partial<Parameters<Library["listVideos"]>[1]> = {}) => {
    const page = await library.listVideos("alice", { limit: 30, ...query });
    return { ids: page.items.map((v) => v.id), total: page.total };
  };
  expect(await list()).toEqual({ ids: ["v4", "v3", "v2", "v1"], total: 4 });
  expect(await list({ category: "#数学" })).toEqual({ ids: ["v2", "v1"], total: 2 });
  expect(await list({ category: "active" })).toEqual({ ids: ["v2"], total: 1 });
  expect(await list({ category: "failed" })).toEqual({ ids: ["v3"], total: 1 });
  expect(await list({ category: "untagged", sort: "oldest" })).toEqual({
    ids: ["v3", "v4"],
    total: 2,
  });
  expect(await list({ sort: "longest" })).toEqual({ ids: ["v2", "v4", "v1", "v3"], total: 4 });
  expect(await library.libraryCategories("alice")).toEqual({
    total: 4,
    active: 1,
    failed: 1,
    untagged: 2,
    tags: [
      { tag: "#数学", count: 2 },
      { tag: "#物理", count: 1 },
    ],
  });
  expect(await library.libraryCategories("bob")).toEqual({
    total: 0,
    active: 0,
    failed: 0,
    untagged: 0,
    tags: [],
  });

  // One at a time, in the order asked for; a cursor only continues its own order.
  const seen: string[] = [];
  let cursor: string | undefined;
  let last = "";
  do {
    const page = await library.listVideos("alice", { cursor, limit: 1, sort: "longest" });
    seen.push(...page.items.map((v) => v.id));
    expect(page.total).toBe(4);
    last = cursor ?? last;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toEqual(["v2", "v4", "v1", "v3"]);
  const wrong = await errorOf(() => library.listVideos("alice", { cursor: last, limit: 1 }));
  expect(wrong.code).toBe("validation_failed");
});

test("paging through videos and transcripts visits every item exactly once", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const { video } = await library.importFromExtension(
      "alice",
      subtitles(`https://www.youtube.com/watch?v=vid${i}`),
    );
    ids.push(video.id);
  }
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await library.listVideos("alice", { cursor, limit: 2 });
    seen.push(...page.items.map((v) => v.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  // Same-millisecond rows tie-break on id, so compare as sets (a duplicate or gap still shows).
  expect([...seen].sort()).toEqual([...ids].sort());

  const video = ids[0] ?? "";
  const segments = Array.from({ length: 7 }, (_, i) => ({
    startMs: i * 1_000,
    endMs: i * 1_000 + 900,
    text: `第 ${i} 句`,
  }));
  recordTranscript(
    server.db,
    { id: video, userId: "alice" },
    {
      origin: "asr",
      engine: null,
      language: null,
      segments,
    },
  );
  const indexes: number[] = [];
  cursor = undefined;
  do {
    const page = await library.transcript("alice", video, { cursor, limit: 3 });
    expect(page.totalSegments).toBe(7);
    indexes.push(...page.segments.map((s) => s.index));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(indexes).toEqual([0, 1, 2, 3, 4, 5, 6]);
  const window = await library.transcript("alice", video, {
    fromMs: 2_500,
    toMs: 4_000,
    limit: 10,
  });
  // Segments overlapping [fromMs, toMs): #2 (2.0–2.9 s) is still being spoken at 2.5 s.
  expect(window.segments.map((s) => s.index)).toEqual([2, 3]);
});
