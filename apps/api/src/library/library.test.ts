import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ImportRequest, Platform } from "@verbatim/contract";
import { DomainError, type Library } from "@verbatim/core";
import {
  claimNextJob,
  editNotes,
  enqueueJob,
  finishJob,
  notesVersions,
  providerSettings,
  recordTranscript,
  reportLive,
  saveMediaFile,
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
const DAY = 86_400_000;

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
  await library.editNotes("alice", video.id, { markdown: "## 我的概要", baseRevision: 1 });
  const calls: Record<string, (id: string) => Promise<unknown>> = {
    getVideo: (id) => library.getVideo("bob", id),
    rename: (id) => library.rename("bob", id, "mine now"),
    remove: (id) => library.remove("bob", id),
    retry: (id) => library.retry("bob", id),
    transcript: (id) => library.transcript("bob", id, { limit: 10 }),
    notes: (id) => library.notes("bob", id),
    editNotes: (id) => library.editNotes("bob", id, { markdown: "x", baseRevision: 1 }),
    notesVersions: (id) => library.notesVersions("bob", id),
    notesVersion: (id) => library.notesVersion("bob", id, 1),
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

test("replaced notes are kept: edits and AI versions, not unchanged text, the newest 30, gone with the video", async () => {
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  const ai = (markdown: string, at: number) =>
    writeGeneratedNotes(
      server.db,
      { videoId: video.id, markdown, model: "m", transcriptRevision: 1, requestedAt: at },
      at,
    );
  const versions = async () =>
    (await library.notesVersions("alice", video.id)).versions.map((v) => [v.revision, v.edited]);
  ai("AI 第一版", 1_000);
  expect(await versions()).toEqual([]);

  await library.editNotes("alice", video.id, { markdown: "我改的", baseRevision: 1 });
  await library.editNotes("alice", video.id, { markdown: "我改的", baseRevision: 2 });
  expect(await versions()).toEqual([[1, false]]);
  const first = { revision: 1, edited: false, model: "m", writtenAt: "1970-01-01T00:00:01.000Z" };
  expect((await library.notesVersions("alice", video.id)).versions).toMatchObject([
    { ...first, length: 6 },
  ]);
  expect(await library.notesVersion("alice", video.id, 1)).toMatchObject({
    ...first,
    length: 6,
    markdown: "AI 第一版",
  });

  // A regeneration's result replaces the person's version, which is kept.
  ai("AI 第二版", Date.now() + 1_000);
  expect(await versions()).toEqual([
    [3, true],
    [1, false],
  ]);
  expect((await library.notesVersion("alice", video.id, 3)).markdown).toBe("我改的");
  expect((await errorOf(() => library.notesVersion("alice", video.id, 2))).code).toBe("not_found");

  for (let revision = 4; revision < 40; revision++) {
    editNotes(server.db, video.id, `第 ${revision} 次修改`, revision);
  }
  const kept = (await library.notesVersions("alice", video.id)).versions;
  expect(kept).toHaveLength(30);
  expect([kept[0]?.revision, kept.at(-1)?.revision]).toEqual([39, 10]);
  expect((await errorOf(() => library.notesVersion("alice", video.id, 9))).code).toBe("not_found");

  await library.remove("alice", video.id);
  expect(server.db.select().from(notesVersions).all()).toEqual([]);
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

/** A video of `platform` whose transcription ran (and failed or succeeded); no files on disk. */
function transcribed(id: string, platform: Platform, outcome: "failed" | "succeeded") {
  const at = new Date();
  server.db
    .insert(videos)
    .values({ id, userId: "alice", platform, title: id, createdAt: at, updatedAt: at })
    .run();
  enqueueJob(server.db, { videoId: id, userId: "alice", kind: "transcribe" });
  const job = claimNextJob(server.db, "w", 60_000);
  if (outcome === "failed") {
    finishJob(server.db, job?.id ?? "", "w", { state: "failed", code: "asr_failed", detail: null });
    return;
  }
  finishJob(server.db, job?.id ?? "", "w", { state: "succeeded" });
  const segments = [{ startMs: 0, endMs: 1_000, text: "你好" }];
  recordTranscript(
    server.db,
    { id, userId: "alice" },
    { origin: "asr", engine: null, language: null, segments },
  );
}

function keepAudio(id: string, savedAt = Date.now()) {
  mkdirSync(join(server.paths.media, id), { recursive: true });
  writeFileSync(join(server.paths.media, id, "audio.mp3"), "audio");
  saveMediaFile(server.db, {
    videoId: id,
    path: `${id}/audio.mp3`,
    mime: "audio/mpeg",
    bytes: 5,
    expiresAt: new Date(savedAt),
    createdAt: new Date(savedAt),
  });
}

test("transcribing again needs audio: fetched again, the original, or the kept audio; else it says what to do", async () => {
  const again = async (id: string) => (await library.getVideo("alice", id)).transcribeAgain;
  const refusal = async (id: string) => (await errorOf(() => library.retry("alice", id))).message;

  // The server fetches Bilibili itself, even for a video imported with subtitles.
  const bili = await library.importFromExtension("alice", subtitles(BILI));
  expect(await again(bili.video.id)).toBe(true);
  // YouTube is subtitles only.
  const yt = await library.importFromExtension("alice", subtitles("https://youtu.be/dQw4w9WgXcQ"));
  expect(await again(yt.video.id)).toBe(false);
  expect(await refusal(yt.video.id)).toBe("YouTube 视频是用字幕导入的，没有音频可以重新转录");

  // Neither the original nor kept audio: a failed upload, transcribed Douyin and Xiaoe videos.
  transcribed("up", "upload", "failed");
  transcribed("dy", "douyin", "succeeded");
  transcribed("xe", "xiaoe", "succeeded");
  for (const id of ["up", "dy", "xe"]) expect(await again(id)).toBe(false);
  expect(await refusal("up")).toBe("音频已经不在服务器上了，请重新上传这个文件");
  for (const id of ["dy", "xe"]) {
    expect(await refusal(id)).toBe(
      "音频已经不在服务器上了：删除这个视频后，回到视频页面用浏览器扩展重新导入",
    );
  }

  // The upload's original back, the audio kept after Douyin's transcription.
  mkdirSync(join(server.paths.sources, "up"), { recursive: true });
  writeFileSync(join(server.paths.sources, "up", "talk.mp3"), "bytes");
  keepAudio("dy");
  for (const id of ["up", "dy"]) {
    expect(await again(id)).toBe(true);
    expect((await library.retry("alice", id)).transcript.state).toBe("queued");
  }
  expect((await errorOf(() => library.retry("alice", "up"))).code).toBe("conflict");
  // A kept-audio row without its file is no audio.
  rmSync(join(server.paths.media, "dy"), { recursive: true });
  expect(await again("dy")).toBe(false);
});

test("audio is kept for good by default; a retention counts from when it was kept, under today's setting", async () => {
  transcribed("v", "upload", "succeeded");
  keepAudio("v", Date.now() - 400 * DAY);
  expect(await library.getVideo("alice", "v")).toMatchObject({
    media: { available: true, expiresAt: null },
    transcribeAgain: true,
  });

  server.cleanup();
  server = testServer({ limits: { mediaRetentionDays: 7 } });
  library = server.library;
  server.db.insert(user).values({ id: "alice", name: "a", email: "a@example.test" }).run();
  transcribed("old", "upload", "succeeded");
  keepAudio("old", Date.now() - 8 * DAY);
  transcribed("new", "upload", "succeeded");
  const savedAt = Date.now() - DAY;
  keepAudio("new", savedAt);
  expect(await library.getVideo("alice", "old")).toMatchObject({
    media: { available: false, expiresAt: null },
    transcribeAgain: false,
  });
  expect(await library.getVideo("alice", "new")).toMatchObject({
    media: { available: true, expiresAt: new Date(savedAt + 7 * DAY).toISOString() },
    transcribeAgain: true,
  });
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
