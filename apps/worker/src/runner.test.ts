import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderSlot } from "@verbatim/contract";
import { JobFailure, noAudioReason, type Platforms } from "@verbatim/core";
import {
  claimNextJob,
  clearAudio,
  coverFile,
  type DataPaths,
  type Db,
  dataPaths,
  editNotes,
  enqueueJob,
  findJob,
  findMediaFile,
  findNotes,
  findTranscript,
  keyContext,
  latestJobs,
  openDatabase,
  providerSettings,
  recordTranscript,
  requeueExpiredLeases,
  SecretBox,
  saveMediaFile,
  setMediaRetentionDays,
  updateVideo,
  user,
  videoById,
  videos,
  writeGeneratedNotes,
} from "@verbatim/db";
import { FAKE_JPEG, fakePlatforms } from "@verbatim/db/testing";
import type { WorkerSettings } from "./config";
import { createWorker } from "./runner";

let dir: string;
let db: Db;
let paths: DataPaths;
const box = new SecretBox(randomBytes(32));

const settings: WorkerSettings = {
  workerId: "test-worker",
  concurrency: 2,
  jobTimeoutMs: 5_000,
  maxDurationMs: 3 * 3_600_000,
  leaseMs: 60_000,
  renewEveryMs: 1_000,
  pollEveryMs: 1_000,
  heartbeatEveryMs: 1_000,
  cleanupEveryMs: 3_600_000,
  coverEveryMs: 60_000,
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-worker-"));
  db = openDatabase(":memory:");
  paths = dataPaths(dir);
  db.insert(user).values({ id: "u", name: "u", email: "u@example.test" }).run();
});
afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

function configure(slot: ProviderSlot, apiKey: string, provider = "siliconflow" as const) {
  db.insert(providerSettings)
    .values({
      userId: "u",
      slot,
      provider,
      baseUrl: null,
      model: `${slot}-model`,
      apiKeyCipher: box.seal(apiKey, keyContext("u", slot)),
      keyHint: "",
      updatedAt: new Date(),
    })
    .run();
}

function addVideo(id = "v", url = "https://www.bilibili.com/video/BV1ab411c7de") {
  const at = new Date();
  db.insert(videos)
    .values({
      id,
      userId: "u",
      platform: "bilibili",
      sourceUrl: url,
      sourceKey: `bilibili:${id}`,
      title: url,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function queueVideo(id = "v") {
  addVideo(id);
  return enqueueJob(db, { videoId: id, userId: "u", kind: "transcribe" });
}

async function runAll(platforms: Platforms, overrides: Partial<WorkerSettings> = {}) {
  const worker = createWorker({
    db,
    platforms,
    paths,
    box,
    settings: { ...settings, ...overrides },
    log: () => {},
  });
  while (worker.tick() > 0) await worker.idle();
}

test("ASR falls back to the backup slot, then notes are written from the stored transcript", async () => {
  configure("asr_primary", "bad-key-primary");
  configure("asr_backup", "good-key-backup", "siliconflow");
  configure("llm", "good-key-llm");
  const jobId = queueVideo();
  await runAll(fakePlatforms());

  expect(findJob(db, jobId)?.state).toBe("succeeded");
  expect(findTranscript(db, "v")).toMatchObject({
    origin: "asr",
    engine: "siliconflow/asr_backup-model",
    revision: 1,
    segmentCount: 4,
  });
  expect(videoById(db, "v")?.title).toBe("Fake video bilibili:v");
  const media = findMediaFile(db, "v");
  expect(media && existsSync(join(paths.media, media.path))).toBe(true);
  expect(findNotes(db, "v")).toMatchObject({
    edited: false,
    model: "llm-model",
    transcriptRevision: 1,
  });
  expect(latestJobs(db, ["v"], "notes").get("v")?.state).toBe("succeeded");
});

test("without any ASR slot the job fails as asr_not_configured; a leaked key is redacted", async () => {
  const jobId = queueVideo();
  await runAll(fakePlatforms());
  expect(findJob(db, jobId)).toMatchObject({ state: "failed", errorCode: "asr_not_configured" });

  configure("asr_primary", "sk-LEAKY-0123456789");
  const second = queueVideo("v2");
  await runAll(
    fakePlatforms({
      async transcribe(_audio, credentials) {
        throw new JobFailure("asr_auth_failed", `rejected ${credentials.apiKey}`);
      },
    }),
  );
  expect(findJob(db, second)).toMatchObject({ state: "failed", errorCode: "asr_auth_failed" });
  expect(findJob(db, second)?.errorDetail).not.toContain("LEAKY");
});

test("a fetched video keeps a cover: the platform's, else one from the media, never failing", async () => {
  configure("asr_primary", "good");
  const platforms = fakePlatforms();
  const cover = (id: string) => videoById(db, id);

  // Bilibili: the platform's cover, copied into the server's own storage.
  queueVideo("bili");
  await runAll(platforms);
  expect(cover("bili")?.coverSource).toBe("https://i0.hdslb.com/fake/bilibili:bili.jpg");
  expect(cover("bili")?.coverAt).toBeInstanceOf(Date);
  expect(existsSync(coverFile(paths, "bili"))).toBe(true);

  // The platform's cover cannot be fetched: a frame from the media instead.
  queueVideo("frame");
  await runAll({
    ...platforms,
    fetchMedia: async (input, workDir, signal, onProgress) => {
      const fetched = await platforms.fetchMedia(input, workDir, signal, onProgress);
      const coverPath = join(workDir, "cover.jpg");
      writeFileSync(coverPath, FAKE_JPEG);
      return { ...fetched, coverUrl: "https://i0.hdslb.com/fail.jpg", coverPath };
    },
  });
  expect(cover("frame")?.coverAt).toBeInstanceOf(Date);
  expect(cover("frame")?.coverSource).toBeNull();
  expect(existsSync(coverFile(paths, "frame"))).toBe(true);

  // No cover to be had: the transcript is done all the same.
  const jobId = queueVideo("none");
  await runAll({
    ...platforms,
    fetchMedia: async (...args) => ({
      ...(await platforms.fetchMedia(...args)),
      coverUrl: "https://i0.hdslb.com/fail.jpg",
    }),
  });
  expect(findJob(db, jobId)?.state).toBe("succeeded");
  expect(cover("none")?.coverAt).toBeNull();
});

test("videos without a cover get one in the background; one that fails waits before a retry", async () => {
  const at = new Date();
  const add = (id: string, platform: "youtube" | "upload", sourceUrl: string | null) =>
    db
      .insert(videos)
      .values({ id, userId: "u", platform, sourceUrl, title: id, createdAt: at, updatedAt: at })
      .run();
  add("yt", "youtube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  add("up", "upload", null);
  addVideo("gone", "https://www.bilibili.com/video/BV1ab411c7de");
  updateVideo(db, "gone", { coverSource: "https://i0.hdslb.com/fail.jpg" });
  const platforms = fakePlatforms();
  const fetched: string[] = [];
  const worker = createWorker({
    db,
    platforms: {
      ...platforms,
      fetchCover: (url, destDir, signal) => {
        fetched.push(url);
        return platforms.fetchCover(url, destDir, signal);
      },
    },
    paths,
    box,
    settings,
    log: () => {},
  });
  await worker.fillCovers();
  expect(videoById(db, "yt")?.coverSource).toBe("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  expect(existsSync(coverFile(paths, "yt"))).toBe(true);
  expect(videoById(db, "up")?.coverAt).toBeNull();
  expect(videoById(db, "gone")?.coverAt).toBeNull();
  await worker.fillCovers();
  expect(fetched.filter((url) => url.includes("fail"))).toHaveLength(1);
  expect(readdirSync(paths.work)).toEqual([]);
});

test("uploads and Douyin videos are transcribed again from the audio kept the first time", async () => {
  configure("asr_primary", "good");
  const at = new Date();
  for (const [id, platform] of [
    ["up", "upload"],
    ["dy", "douyin"],
  ] as const) {
    db.insert(videos)
      .values({ id, userId: "u", platform, title: id, createdAt: at, updatedAt: at })
      .run();
    mkdirSync(join(paths.sources, id), { recursive: true });
    writeFileSync(join(paths.sources, id, "talk.mp4"), "original");
    enqueueJob(db, { videoId: id, userId: "u", kind: "transcribe" });
  }
  const platforms = fakePlatforms();
  await runAll(platforms);
  expect(existsSync(join(paths.sources, "up"))).toBe(false);

  // Again, after the original is gone: the upload's audio is normalised into the job's folder as
  // usual; the Douyin one is handed back as is (already an MP3), so it is the kept file itself.
  // An older copy under another name goes once the new one is kept.
  writeFileSync(join(paths.media, "up", "audio.m4a"), "older copy");
  const reads: { id: string; path: string; there: boolean }[] = [];
  for (const id of ["up", "dy"]) enqueueJob(db, { videoId: id, userId: "u", kind: "transcribe" });
  await runAll({
    ...platforms,
    async fetchMedia(input, workDir, signal, onProgress) {
      if (input.kind !== "file") throw new Error("expected a file");
      const id = input.path.includes(join("media", "up")) ? "up" : "dy";
      reads.push({ id, path: input.path, there: existsSync(input.path) });
      const fetched = await platforms.fetchMedia(input, workDir, signal, onProgress);
      return id === "dy" ? { ...fetched, audioPath: input.path } : fetched;
    },
  });
  expect(reads.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { id: "dy", path: join(paths.media, "dy", "audio.mp3"), there: true },
    { id: "up", path: join(paths.media, "up", "audio.mp3"), there: true },
  ]);
  for (const id of ["up", "dy"]) {
    expect(latestJobs(db, [id], "transcribe").get(id)?.state).toBe("succeeded");
    expect(findTranscript(db, id)?.revision).toBe(2);
    const media = findMediaFile(db, id);
    expect(media && readdirSync(join(paths.media, id))).toEqual(["audio.mp3"]);
    expect(media?.path).toBe(join(id, "audio.mp3"));
  }
});

test("Douyin is asked only when the server holds no audio of the video; Bilibili is fetched every time", async () => {
  configure("asr_primary", "good");
  const at = new Date();
  const add = (id: string, platform: "douyin" | "bilibili", sourceUrl: string) =>
    db
      .insert(videos)
      .values({
        id,
        userId: "u",
        platform,
        sourceUrl,
        sourceKey: `${platform}:${id}`,
        title: sourceUrl,
        createdAt: at,
        updatedAt: at,
      })
      .run();
  add("pasted", "douyin", "https://www.douyin.com/video/7300000000000000001");
  add("imported", "douyin", "https://www.douyin.com/video/7300000000000000002");
  add("bili", "bilibili", "https://www.bilibili.com/video/BV1ab411c7de");
  // What the extension handed over for the second one.
  mkdirSync(join(paths.sources, "imported"), { recursive: true });
  writeFileSync(join(paths.sources, "imported", "download.m4a"), "original");

  const platforms = fakePlatforms();
  const read: string[] = [];
  const transcribe = async (id: string) => {
    enqueueJob(db, { videoId: id, userId: "u", kind: "transcribe" });
    await runAll({
      ...platforms,
      fetchMedia(input, workDir, signal, onProgress) {
        read.push(input.kind === "source" ? `source ${input.source.sourceKey}` : input.path);
        return platforms.fetchMedia(input, workDir, signal, onProgress);
      },
    });
    expect(latestJobs(db, [id], "transcribe").get(id)?.state).toBe("succeeded");
    return read.at(-1);
  };
  const kept = (id: string) => join(paths.media, id, "audio.mp3");

  expect(await transcribe("pasted")).toBe("source douyin:pasted");
  expect(await transcribe("pasted")).toBe(kept("pasted"));
  expect(await transcribe("imported")).toBe(join(paths.sources, "imported", "download.m4a"));
  expect(await transcribe("imported")).toBe(kept("imported"));
  expect(await transcribe("bili")).toBe("source bilibili:bili");
  expect(await transcribe("bili")).toBe("source bilibili:bili");

  // Deleted (or past its retention): there is nothing left but Douyin itself.
  clearAudio(db, paths, { userId: "u", videoId: "pasted" });
  expect(await transcribe("pasted")).toBe("source douyin:pasted");
});

test("an upload is transcribed again from kept audio only while the site keeps it; else the job says why", async () => {
  configure("asr_primary", "good");
  const at = new Date();
  db.insert(videos)
    .values({
      id: "up",
      userId: "u",
      platform: "upload",
      title: "up",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  mkdirSync(join(paths.media, "up"), { recursive: true });
  writeFileSync(join(paths.media, "up", "audio.mp3"), "kept");
  saveMediaFile(db, {
    videoId: "up",
    path: join("up", "audio.mp3"),
    mime: "audio/mpeg",
    bytes: 4,
    expiresAt: at,
    createdAt: new Date(Date.now() - 40 * 86_400_000),
  });
  const again = async () => {
    enqueueJob(db, { videoId: "up", userId: "u", kind: "transcribe" });
    await runAll(fakePlatforms());
    return latestJobs(db, ["up"], "transcribe").get("up");
  };
  const gone = {
    state: "failed",
    errorCode: "source_unavailable",
    errorDetail: noAudioReason("upload"),
  };

  // Kept 40 days ago: past the default 30 days, within 90 once an admin chooses them.
  expect(await again()).toMatchObject(gone);
  setMediaRetentionDays(db, 90);
  expect((await again())?.state).toBe("succeeded");
  // Deleted by its owner or an admin: a transcription that slipped in afterwards fails the same way.
  clearAudio(db, paths, { userId: "u", videoId: "up" });
  expect(await again()).toMatchObject(gone);
});

test("a job past its wall-clock limit is aborted and fails as timed_out", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  await runAll(
    fakePlatforms({
      fetchMedia: (_input, _dir, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    }),
    { jobTimeoutMs: 50 },
  );
  expect(findJob(db, jobId)).toMatchObject({ state: "failed", errorCode: "timed_out" });
});

test("a worker whose lease was taken over drops its result", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const platforms = fakePlatforms();
  await runAll({
    ...platforms,
    async transcribe(audio, credentials, signal, onProgress) {
      // Meanwhile the queue decided this worker was dead and gave the job to another one.
      const later = Date.now() + settings.leaseMs + 1;
      requeueExpiredLeases(db, later);
      claimNextJob(db, "other-worker", settings.leaseMs, later);
      return platforms.transcribe(audio, credentials, signal, onProgress);
    },
  });
  expect(findTranscript(db, "v")).toBeUndefined();
  expect(findJob(db, jobId)).toMatchObject({ state: "running", leaseOwner: "other-worker" });
});

test("notes a person edits while generation runs are kept; a re-transcript only marks them stale", async () => {
  configure("llm", "good");
  addVideo();
  const row = { id: "v", userId: "u" };
  const segments = [{ startMs: 0, endMs: 1_000, text: "一" }];
  // The transcript queues a notes job; the person saves an edit while it is being generated.
  expect(
    recordTranscript(db, row, { origin: "asr", engine: null, language: null, segments })
      .notesQueued,
  ).toBe(true);
  writeGeneratedNotes(db, {
    videoId: "v",
    markdown: "AI",
    model: "m",
    transcriptRevision: 1,
    requestedAt: 0,
  });
  const platforms = fakePlatforms();
  await runAll({
    ...platforms,
    async writeNotes(input, credentials, signal, onProgress) {
      editNotes(db, "v", "我的修改", 1, Date.now() + 5);
      return platforms.writeNotes(input, credentials, signal, onProgress);
    },
  });
  expect(findNotes(db, "v")).toMatchObject({ markdown: "我的修改", edited: true });

  const again = recordTranscript(db, row, {
    origin: "asr",
    engine: null,
    language: null,
    segments,
  });
  expect(again.notesQueued).toBe(false);
  expect(findNotes(db, "v")?.transcriptRevision).toBe(1);
  expect(findTranscript(db, "v")?.revision).toBe(2);
});

test("speakers stored with the transcript reach the notes model", async () => {
  configure("llm", "good");
  addVideo();
  const segments = [
    { startMs: 0, endMs: 1_000, text: "你好吗？", speaker: 0 },
    { startMs: 1_000, endMs: 2_000, text: "很好。", speaker: 1 },
  ];
  recordTranscript(
    db,
    { id: "v", userId: "u" },
    { origin: "asr", engine: null, language: null, segments },
  );
  const platforms = fakePlatforms();
  const seen: (number | undefined)[] = [];
  await runAll({
    ...platforms,
    async writeNotes(input, credentials, signal, onProgress) {
      seen.push(...input.segments.map((s) => s.speaker));
      return platforms.writeNotes(input, credentials, signal, onProgress);
    },
  });
  expect(seen).toEqual([0, 1]);
});

test("thinking and draft are saved together while the model works, and gone when the job ends", async () => {
  configure("llm", "good");
  addVideo();
  const segments = [{ startMs: 0, endMs: 1_000, text: "一" }];
  recordTranscript(
    db,
    { id: "v", userId: "u" },
    { origin: "asr", engine: null, language: null, segments },
  );
  const liveNow = () => {
    const job = latestJobs(db, ["v"], "notes").get("v");
    return { draft: job?.draft ?? null, thinking: job?.thinking ?? null };
  };
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));
  const platforms = fakePlatforms();
  const seen: ReturnType<typeof liveNow>[] = [];
  await runAll({
    ...platforms,
    async writeNotes(input, credentials, signal, onProgress, live) {
      live?.onThinking?.("先通读转录");
      await pause();
      seen.push(liveNow());
      live?.onThinking?.("先通读转录，再分节");
      live?.onDraft?.("## 概览");
      await pause();
      return platforms.writeNotes(input, credentials, signal, onProgress);
    },
  });
  expect(seen).toEqual([{ draft: null, thinking: "先通读转录" }]);
  expect(latestJobs(db, ["v"], "notes").get("v")?.state).toBe("succeeded");
  expect(liveNow()).toEqual({ draft: null, thinking: null });

  // A failed job keeps neither.
  enqueueJob(db, { videoId: "v", userId: "u", kind: "notes" });
  await runAll({
    ...platforms,
    async writeNotes(_input, _credentials, _signal, _onProgress, live) {
      live?.onThinking?.("想好了");
      live?.onDraft?.("## 写到一半");
      await pause();
      seen.push(liveNow());
      throw new JobFailure("llm_failed", "断了");
    },
  });
  expect(seen.at(-1)).toEqual({ draft: "## 写到一半", thinking: "想好了" });
  expect(latestJobs(db, ["v"], "notes").get("v")).toMatchObject({
    state: "failed",
    draft: null,
    thinking: null,
  });
});
