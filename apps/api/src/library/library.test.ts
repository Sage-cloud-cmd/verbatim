import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ImportRequest, Platform, TranscriptState } from "@verbatim/contract";
import {
  DomainError,
  JobFailure,
  type Library,
  NO_LINK,
  noAudioReason,
  type Platforms,
  UNSUPPORTED_LINK,
} from "@verbatim/core";
import {
  claimNextJob,
  enqueueJob,
  finishJob,
  jobs,
  openDatabase,
  providerSettings,
  recordTranscript,
  reportLive,
  saveMediaFile,
  transcripts,
  user,
  videos,
  writeGeneratedNotes,
} from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { testServer } from "../testing";
import { createLibrary } from "./library";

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

/** Fails the next queued transcription as if the person's speech account had run dry. */
function failNextTranscription() {
  const job = claimNextJob(server.db, "w", 60_000);
  expect(job?.kind).toBe("transcribe");
  finishJob(server.db, job?.id ?? "", "w", {
    state: "failed",
    code: "asr_quota_exceeded",
    detail: "欠费",
  });
}

test("transcribing again and failing keeps the transcript and notes readable, and out of 失败", async () => {
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  writeGeneratedNotes(server.db, {
    videoId: video.id,
    markdown: "## 概要",
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  await library.retry("alice", video.id);
  failNextTranscription();

  const after = await library.getVideo("alice", video.id);
  expect(after.transcript).toEqual({
    state: "ready",
    retryFailed: { code: "asr_quota_exceeded", detail: "欠费" },
  });
  expect(after.notes).toEqual({ state: "ready", edited: false, stale: false });
  expect((await library.transcript("alice", video.id, { limit: 10 })).segments).toHaveLength(2);
  expect((await library.notes("alice", video.id)).markdown).toBe("## 概要");
  // Not a failed video: the 失败 category and the state filter see a ready one.
  const ids = async (query: Partial<Parameters<Library["listVideos"]>[1]>) =>
    (await library.listVideos("alice", { limit: 30, ...query })).items.map((v) => v.id);
  expect(await ids({ category: "failed" })).toEqual([]);
  expect(await ids({ transcriptState: "failed" })).toEqual([]);
  expect(await ids({ transcriptState: "ready" })).toEqual([video.id]);
  expect((await library.libraryCategories("alice")).failed).toBe(0);
  // Its link coming by again (DeepTutor asking about it) does not transcribe it once more.
  const again = await library.submit("alice", { kind: "url", url: BILI });
  expect(again).toMatchObject({ reused: true, video: { transcript: { state: "ready" } } });
  expect(claimNextJob(server.db, "w", 60_000)).toBeNull();
});

test("a page import may try again after a failed retry, as after any failed transcription", async () => {
  const media: ImportRequest = {
    kind: "media",
    pageUrl: "https://www.douyin.com/video/7300000000000000009",
    title: "抖音视频",
    mediaUrl: "https://v26.douyinvod.com/audio/abc",
  };
  const { video } = await library.importFromExtension("alice", media);
  await server.downloads.idle();
  const first = claimNextJob(server.db, "w", 60_000);
  finishJob(server.db, first?.id ?? "", "w", { state: "succeeded" });
  recordTranscript(
    server.db,
    { id: video.id, userId: "alice" },
    {
      origin: "asr",
      engine: null,
      language: null,
      segments: [{ startMs: 0, endMs: 1, text: "字" }],
    },
  );
  await library.retry("alice", video.id);
  failNextTranscription();

  const imported = await library.importFromExtension("alice", media);
  expect(imported).toMatchObject({ reused: true, video: { id: video.id } });
  expect(imported.video.transcript.state).toBe("fetching");
  await server.downloads.idle();
});

test("a Douyin link is queued for the server to fetch; 小鹅通 and YouTube links still need the extension", async () => {
  const page = "https://www.douyin.com/video/7300000000000000005";
  const pasted = await library.submit("alice", {
    kind: "url",
    url: `7.94 复制打开抖音，看看【作品】 ${page} 好看`,
  });
  expect(pasted).toMatchObject({
    reused: false,
    video: { platform: "douyin", sourceUrl: page, transcript: { state: "queued", position: 1 } },
  });
  expect(claimNextJob(server.db, "w", 60_000)).toMatchObject({
    videoId: pasted.video.id,
    kind: "transcribe",
  });

  for (const url of [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://appabc.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f",
  ]) {
    const refused = await errorOf(() => library.submit("alice", { kind: "url", url }));
    expect(refused.code).toBe("unsupported_source");
    // The refusal no longer sends anyone with a Douyin link to the extension.
    expect(refused.message).not.toContain("抖音");
  }
});

test("a link that cannot be taken says why: the adapter's own words, else what links are taken", async () => {
  const answering = (recognize: Platforms["recognize"]) =>
    createLibrary({
      db: server.db,
      platforms: fakePlatforms({ recognize }),
      paths: server.paths,
      limits: server.config.limits,
      downloads: server.downloads,
    });
  const said = async (lib: Library, url: string) =>
    errorOf(() => lib.submit("alice", { kind: "url", url }));

  const shortLink = answering(async () => {
    throw new JobFailure("source_unavailable", "短链接解析失败，请稍后重试或粘贴完整链接");
  });
  expect(await said(shortLink, "https://b23.tv/abc")).toEqual({
    code: "unsupported_source",
    message: "短链接解析失败，请稍后重试或粘贴完整链接",
  });
  // Something that is not the adapter's word for anyone is not passed on.
  const broken = answering(async () => {
    throw new Error("at parse (recognize.ts:12) secret=abc");
  });
  expect((await said(broken, "https://b23.tv/abc")).message).not.toContain("secret");

  const unknown = answering(async () => null);
  expect(await said(unknown, "看看这个 https://www.xiaohongshu.com/explore/abc")).toEqual({
    code: "unsupported_source",
    message: UNSUPPORTED_LINK,
  });
  expect((await said(unknown, "这里没有链接")).message).toBe(NO_LINK);
});

test("a Douyin video the extension imported is the one a pasted link returns, and the other way round", async () => {
  const page = "https://www.douyin.com/video/7300000000000000006";
  const media: ImportRequest = {
    kind: "media",
    pageUrl: page,
    title: "抖音视频",
    mediaUrl: "https://v26.douyinvod.com/audio/abc",
  };
  const imported = await library.importFromExtension("alice", media);
  const pasted = await library.submit("alice", { kind: "url", url: page });
  expect(pasted).toMatchObject({ reused: true, video: { id: imported.video.id } });

  const first = await library.submit("bob", { kind: "url", url: page });
  const fromPage = await library.importFromExtension("bob", media);
  expect(fromPage).toMatchObject({ reused: true, video: { id: first.video.id } });
  // One job each, once Alice's audio is in: neither second way in queued or downloaded anything.
  await server.downloads.idle();
  const queued = [claimNextJob(server.db, "w", 60_000), claimNextJob(server.db, "w", 60_000)];
  expect(queued.map((job) => job?.videoId).sort()).toEqual(
    [imported.video.id, first.video.id].sort(),
  );
  expect(claimNextJob(server.db, "w", 60_000)).toBeNull();
  expect(existsSync(join(server.paths.sources, first.video.id))).toBe(false);
});

const LESSON = `https://img.ixuecheng.cn/upload/videos/2026/09/${"ab".repeat(16)}.mp4`;

test("a lesson link from the extension starts with the page's title and length; a pasted address is a lesson with a plain name", async () => {
  const imported = await library.importFromExtension("alice", {
    kind: "link",
    pageUrl: LESSON,
    title: "第三讲 现金流量表",
    durationMs: 2_400_000,
  });
  expect(imported).toMatchObject({
    reused: false,
    video: { platform: "xuecheng", title: "第三讲 现金流量表", durationMs: 2_400_000 },
  });
  // Seen again (here: pasted into the box), it is the same video, whatever else comes with it.
  const again = await library.submit("alice", { kind: "url", url: LESSON });
  expect(again).toMatchObject({ reused: true, video: { id: imported.video.id } });
  const other = await library.importFromExtension("alice", {
    kind: "link",
    pageUrl: LESSON,
    title: "别的标题",
  });
  expect(other.video).toMatchObject({ id: imported.video.id, title: "第三讲 现金流量表" });

  const bare = await library.submit("bob", { kind: "url", url: LESSON });
  expect(bare.video).toMatchObject({ title: "学丞课程视频", durationMs: null });
  // The server fetches these itself, so 「重新转录」 is offered.
  expect((await library.getVideo("alice", imported.video.id)).transcribeAgain).toBe(true);
});

/** A library on the test server's database with its own clock and room for a whole course. */
function clockedLibrary() {
  const clock = { now: 1_000 };
  const clocked = createLibrary({
    db: server.db,
    platforms: fakePlatforms(),
    paths: server.paths,
    limits: { ...server.config.limits, maxActiveJobsPerUser: 10 },
    downloads: server.downloads,
    now: () => clock.now,
  });
  return { clock, clocked };
}

/** Every queued job, in the order workers take them. */
function claimEverything(): string[] {
  const order: string[] = [];
  for (
    let job = claimNextJob(server.db, "w", 60_000);
    job;
    job = claimNextJob(server.db, "w", 60_000)
  )
    order.push(job.videoId);
  return order;
}

test("a course's lessons, retries included, wait behind the videos their owner sends one at a time", async () => {
  const { clock, clocked } = clockedLibrary();
  const lesson = async (stem: string) => {
    const url = `https://img.ixuecheng.cn/upload/videos/2026/09/${stem.repeat(16)}.mp4`;
    return (await clocked.importFromExtension("alice", { kind: "link", pageUrl: url })).video.id;
  };
  const one = async (who: string, bv: string) =>
    (await clocked.submit(who, { kind: "url", url: `https://www.bilibili.com/video/${bv}` })).video
      .id;
  const first = await lesson("ab");
  clock.now = 2_000;
  const second = await lesson("cd");
  clock.now = 3_000;
  const bobs = await one("bob", "BV1ab411c7d1");
  clock.now = 4_000;
  const single = await one("alice", "BV1ab411c7d2");
  expect(claimEverything()).toEqual([single, bobs, first, second]);

  // The course ran out of balance; sent again later, its lessons are still lessons.
  for (const job of server.db.select().from(jobs).all()) {
    if (job.state === "running") {
      finishJob(server.db, job.id, "w", {
        state: "failed",
        code: "asr_quota_exceeded",
        detail: null,
      });
    }
  }
  clock.now = 5_000;
  await clocked.retry("alice", first);
  clock.now = 6_000;
  const later = await one("alice", "BV1ab411c7d3");
  expect(claimEverything()).toEqual([later, first]);
});

test("the place a submission answers with is the place workers take it in, and stays so", async () => {
  const { clock, clocked } = clockedLibrary();
  const place = (response: { video: { transcript: TranscriptState } }) =>
    response.video.transcript.state === "queued" ? response.video.transcript.position : null;
  const lesson = (stem: string) =>
    clocked.importFromExtension("alice", {
      kind: "link",
      pageUrl: `https://img.ixuecheng.cn/upload/videos/2026/09/${stem.repeat(16)}.mp4`,
    });
  const one = (who: string, bv: string) =>
    clocked.submit(who, { kind: "url", url: `https://www.bilibili.com/video/${bv}` });

  const first = await lesson("ab");
  clock.now = 2_000;
  const second = await lesson("cd");
  clock.now = 3_000;
  const bobs = await one("bob", "BV1ab411c7d1");
  clock.now = 4_000;
  const single = await one("alice", "BV1ab411c7d2");
  expect([first, second, bobs, single].map(place)).toEqual([1, 2, 2, 1]);
  // Bob was told 第 2 位 before Alice sent her single video, and it is still true after it.
  const order = claimEverything();
  expect(order.indexOf(bobs.video.id) + 1).toBe(2);
  expect(order.indexOf(single.video.id) + 1).toBe(1);
});

test("a link import of another platform keeps its address as the title until the worker knows better", async () => {
  const bare = await library.importFromExtension("alice", { kind: "link", pageUrl: BILI });
  expect(bare.video.title).toBe(BILI);
  const named = await library.importFromExtension("bob", {
    kind: "link",
    pageUrl: BILI,
    title: "一个标题",
    durationMs: 61_000,
  });
  expect(named.video).toMatchObject({ title: "一个标题", durationMs: 61_000 });
});

test("more active transcriptions than the per-person limit are refused", async () => {
  await library.submit("alice", { kind: "url", url: BILI });
  await library.submit("alice", { kind: "url", url: "https://cdn.example.test/a.mp3" });
  const refused = await errorOf(() =>
    library.submit("alice", { kind: "url", url: "https://cdn.example.test/b.mp3" }),
  );
  expect(refused.code).toBe("limit_reached");
  // The page shows this sentence as it is: the limit in it is the configured one.
  expect(refused.message).toBe("排队和转录中的视频最多 2 个，请等前面的转完再提交");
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

test("a transcript whose speakers are still to come says so, and stops saying so once they are in", async () => {
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  const info = async () => (await library.getVideo("alice", video.id)).transcriptInfo;
  expect(await info()).not.toHaveProperty("speakersPending");
  const text = { origin: "asr" as const, engine: null, language: null };
  const segments = [{ startMs: 0, endMs: 1_000, text: "你好" }];
  const row = { id: video.id, userId: "alice" };
  recordTranscript(server.db, row, { ...text, segments, speakersPending: true });
  expect(await info()).toMatchObject({ revision: 2, speakersPending: true });
  const spoken = segments.map((segment) => ({ ...segment, speaker: 0 }));
  recordTranscript(server.db, row, { ...text, segments: spoken });
  expect(await info()).toMatchObject({ revision: 3 });
  expect(await info()).not.toHaveProperty("speakersPending");
});

test("minutes the transcript has no text for, and voices not told apart, are shown with it", async () => {
  const { video } = await library.importFromExtension("alice", subtitles(BILI));
  const info = async () => (await library.getVideo("alice", video.id)).transcriptInfo;
  // The only transcript there is: as the worker would have stored it.
  const store = (set: Partial<typeof transcripts.$inferInsert>) =>
    server.db.update(transcripts).set(set).run();
  expect(await info()).not.toHaveProperty("gaps");
  expect(await info()).not.toHaveProperty("speakersMissing");

  store({ gaps: "[[60000,95000],[120000,121500]]", speakersMissing: "说话人分离没有完成" });
  expect(await info()).toMatchObject({
    gaps: [
      { startMs: 60_000, endMs: 95_000 },
      { startMs: 120_000, endMs: 121_500 },
    ],
    speakersMissing: "说话人分离没有完成",
  });
  // Whatever else is in the column leaves the video readable, with what can be read of it.
  store({ gaps: '[[5000,1000],"x",[7000,9000,1],[-5,10],[1.5,2],[3000,4000]]' });
  expect((await info())?.gaps).toEqual([{ startMs: 3_000, endMs: 4_000 }]);
  store({ gaps: "{not json", speakersMissing: null });
  expect(await info()).not.toHaveProperty("gaps");
  expect(await info()).not.toHaveProperty("speakersMissing");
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
      transcriptRevision: 1,
      startMs: 0,
      snippet: "今天讲机器学习的基本概念",
      series: null,
    },
  ]);
  expect((await search("DESCENT")).hits.map((h) => h.startMs)).toEqual([2_000]);
  expect((await search("概念")).hits.map((h) => h.match)).toEqual(["transcript"]);
  expect((await search("视频")).hits.map((h) => h.match)).toEqual(["title"]);
  expect((await search('"OR 机器')).hits).toEqual([]);
  expect((await search("%")).hits).toEqual([]);
});

test("a search across the library says which videos match and how often; one video's does not", async () => {
  const course = await library.importFromExtension("alice", subtitles(BILI, "机器学习的定义"));
  const other = await library.importFromExtension(
    "alice",
    subtitles("https://www.youtube.com/watch?v=abc123", "机器学习和统计"),
  );
  const all = await library.search("alice", { q: "机器学习", limit: 1 });
  expect(all.total).toBe(2);
  expect(all.videos?.map((v) => [v.videoId, v.hits]).sort()).toEqual(
    [
      [course.video.id, 1],
      [other.video.id, 1],
    ].sort(),
  );
  const next = await library.search("alice", {
    q: "机器学习",
    limit: 1,
    cursor: all.nextCursor ?? undefined,
  });
  expect([...all.hits, ...next.hits].map((h) => h.videoId).sort()).toEqual(
    [course.video.id, other.video.id].sort(),
  );
  expect(next.nextCursor).toBeNull();
  const one = await library.search("alice", { q: "机器学习", limit: 5, videoId: course.video.id });
  expect(one.total).toBe(1);
  expect(one).not.toHaveProperty("videos");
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

test("a transcript page is the transcript at one moment, even when it is replaced mid-read", async () => {
  // Two connections to one database file, as the API and the worker have.
  const file = join(server.paths.root, "two-processes.db");
  const api = openDatabase(file);
  const worker = openDatabase(file);
  try {
    const at = new Date();
    api.insert(user).values({ id: "carol", name: "c", email: "c@example.test" }).run();
    api
      .insert(videos)
      .values({
        id: "v",
        userId: "carol",
        platform: "upload",
        title: "v",
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const row = { id: "v", userId: "carol" };
    const saying = (text: string) => ({
      origin: "asr" as const,
      engine: null,
      language: null,
      segments: [{ startMs: 0, endMs: 1_000, text }],
    });
    recordTranscript(api, row, saying("第一版"));
    const reader = createLibrary({
      db: api,
      platforms: fakePlatforms(),
      paths: server.paths,
      limits: server.config.limits,
      downloads: server.downloads,
    });
    // The worker stores a new transcript just as the API goes on to read the segments.
    const prepare = api.$client.prepare.bind(api.$client);
    let replaced = false;
    api.$client.prepare = ((sql: string, ...rest: []) => {
      if (!replaced && sql.includes('from "segments"')) {
        replaced = true;
        recordTranscript(worker, row, saying("第二版"));
      }
      return prepare(sql, ...rest);
    }) as typeof api.$client.prepare;

    const page = await reader.transcript("carol", "v", { limit: 10 });
    expect({ replaced, revision: page.revision, text: page.segments.map((s) => s.text) }).toEqual({
      replaced: true,
      revision: 1,
      text: ["第一版"],
    });
  } finally {
    api.$client.close();
    worker.$client.close();
  }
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

  // Neither the original nor kept audio: a failed upload, a transcribed Xiaoe lesson. A Douyin
  // video needs neither: like Bilibili, the server fetches it again.
  transcribed("up", "upload", "failed");
  transcribed("xe", "xiaoe", "succeeded");
  transcribed("dy", "douyin", "succeeded");
  for (const id of ["up", "xe"]) expect(await again(id)).toBe(false);
  expect(await again("dy")).toBe(true);
  expect(await refusal("up")).toBe("音频已经不在服务器上了，请重新上传这个文件");
  expect(await refusal("xe")).toBe(noAudioReason("xiaoe"));

  // The upload's original back, the audio kept after the lesson's transcription.
  mkdirSync(join(server.paths.sources, "up"), { recursive: true });
  writeFileSync(join(server.paths.sources, "up", "talk.mp3"), "bytes");
  keepAudio("xe");
  for (const id of ["up", "xe"]) {
    expect(await again(id)).toBe(true);
    expect((await library.retry("alice", id)).transcript.state).toBe("queued");
  }
  expect((await errorOf(() => library.retry("alice", "up"))).code).toBe("conflict");
  // A kept-audio row without its file is no audio.
  rmSync(join(server.paths.media, "xe"), { recursive: true });
  expect(await again("xe")).toBe(false);
});

test("a 小鹅通 lesson whose audio never arrived is handed over again from its page, without deleting it", async () => {
  const lesson: ImportRequest = {
    kind: "media",
    pageUrl: "https://appabc.h5.xet.pomoho.com/p/course/video/v_66a1b2c3d4e5f",
    title: "第一课",
    mediaUrl: "https://media.example.test/expired/audio.m4a",
  };
  const { video } = await library.importFromExtension("alice", lesson);
  await server.downloads.idle();
  const failed = await library.getVideo("alice", video.id);
  expect(failed).toMatchObject({ transcript: { state: "failed" }, transcribeAgain: false });

  // What the page is told to do (「重新交给 Verbatim」) works on the very same video.
  const again = await library.importFromExtension("alice", {
    ...lesson,
    mediaUrl: "https://media.example.test/fresh/audio.m4a",
  });
  expect(again).toMatchObject({ reused: true, video: { id: video.id } });
  await server.downloads.idle();
  expect((await library.getVideo("alice", video.id)).transcript.state).toBe("queued");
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
