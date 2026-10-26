import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderKind, ProviderSlot, SegmentInput } from "@verbatim/contract";
import { JobFailure, noAudioReason, type PartialText, type Platforms } from "@verbatim/core";
import {
  allSegments,
  claimNextJob,
  clearAudio,
  coverFile,
  type DataPaths,
  type Db,
  dataPaths,
  deleteProviderRow,
  deleteVideo,
  editNotes,
  enqueueJob,
  findJob,
  findMediaFile,
  findNotes,
  findTranscript,
  keyContext,
  latestHeartbeat,
  latestJobs,
  moveSpeechRow,
  openDatabase,
  providerRow,
  providerSettings,
  readTextSoFar,
  recordTranscript,
  removeProviderRow,
  requeueExpiredLeases,
  SecretBox,
  saveMediaFile,
  saveProviderRow,
  setMediaRetentionDays,
  speakersPending,
  transcriptSoFar,
  updateVideo,
  user,
  type VideoRow,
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
  notesConcurrency: 2,
  jobTimeoutMs: 5_000,
  maxDurationMs: 3 * 3_600_000,
  leaseMs: 60_000,
  renewEveryMs: 1_000,
  progressEveryMs: 1_000,
  soFarEveryMs: 20,
  pollEveryMs: 1_000,
  sweepEveryMs: 1_000,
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

function configure(
  slot: ProviderSlot,
  apiKey: string,
  provider: ProviderKind = "siliconflow",
  userId = "u",
  savedAt = new Date(),
) {
  db.insert(providerSettings)
    .values({
      userId,
      slot,
      provider,
      baseUrl: null,
      model: `${slot}-model`,
      apiKeyCipher: box.seal(apiKey, keyContext(userId, slot)),
      keyHint: "",
      updatedAt: savedAt,
    })
    .run();
}

function addVideo(
  id = "v",
  url = "https://www.bilibili.com/video/BV1ab411c7de",
  platform: VideoRow["platform"] = "bilibili",
  userId = "u",
) {
  const at = new Date();
  db.insert(videos)
    .values({
      id,
      userId,
      platform,
      sourceUrl: url,
      sourceKey: `${platform}:${id}`,
      title: url,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

/** `at` orders jobs queued in the same test: within one millisecond the queue goes by id. */
function queueVideo(id = "v", at = Date.now()) {
  addVideo(id);
  return enqueueJob(db, { videoId: id, userId: "u", kind: "transcribe" }, at);
}

async function runAll(
  platforms: Platforms,
  overrides: Partial<WorkerSettings> = {},
  log: (message: string) => void = () => {},
) {
  const worker = createWorker({
    db,
    platforms,
    paths,
    box,
    settings: { ...settings, ...overrides },
    log,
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

test("a recognizer that fails leaves a log line saying which slot, why, and what is tried next; never a key or a link", async () => {
  configure("asr_primary", "sk-LEAKY-0123456789");
  configure("asr_backup", "good-key-backup");
  const platforms = fakePlatforms();
  const lines: string[] = [];
  const first = queueVideo("v1");
  await runAll(
    {
      ...platforms,
      async transcribe(audio, credentials, ...rest) {
        if (credentials.apiKey.includes("LEAKY")) {
          throw new JobFailure("asr_failed", `百炼返回 HTTP 400（X）${credentials.apiKey}`);
        }
        return platforms.transcribe(audio, credentials, ...rest);
      },
    },
    {},
    (line) => lines.push(line),
  );
  expect(findJob(db, first)?.state).toBe("succeeded");
  const failed = lines.filter((line) => line.includes(" failed, "));
  expect(failed).toEqual([
    `job ${first}: asr_primary siliconflow/asr_primary-model failed, asr_failed: 百炼返回 HTTP 400（X）***; trying asr_backup`,
  ]);

  // A bug's message may carry a signed link: only its name is logged. The last slot names no next.
  deleteProviderRow(db, "u", "asr_backup");
  lines.length = 0;
  const second = queueVideo("v2");
  await runAll(
    fakePlatforms({
      async transcribe() {
        throw new TypeError("fetch https://cdn.example/a.mp3?sig=SECRET failed");
      },
    }),
    {},
    (line) => lines.push(line),
  );
  expect(findJob(db, second)).toMatchObject({ state: "failed", errorCode: "internal" });
  expect(lines.filter((line) => line.includes(" failed, "))).toEqual([
    `job ${second}: asr_primary siliconflow/asr_primary-model failed, internal (TypeError)`,
  ]);
});

test("without any ASR slot the job fails as asr_not_configured before fetching anything; a leaked key is redacted", async () => {
  const jobId = queueVideo();
  let fetches = 0;
  const platforms = fakePlatforms();
  await runAll({
    ...platforms,
    fetchMedia(...args) {
      fetches++;
      return platforms.fetchMedia(...args);
    },
  });
  expect(findJob(db, jobId)).toMatchObject({ state: "failed", errorCode: "asr_not_configured" });
  expect(fetches).toBe(0);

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

/**
 * Fake platforms whose recognizer fails with `answers[key]` when there is one for the key it is
 * given; what is fetched is listed by source key.
 */
function answering(answers: Record<string, JobFailure | undefined>) {
  const fetched: string[] = [];
  const platforms = fakePlatforms();
  const answered: Platforms = {
    ...platforms,
    async fetchMedia(input, ...rest) {
      if (input.kind === "source") fetched.push(input.source.sourceKey);
      return platforms.fetchMedia(input, ...rest);
    },
    async transcribe(audio, credentials, ...rest) {
      const failure = answers[credentials.apiKey];
      if (failure) throw failure;
      return platforms.transcribe(audio, credentials, ...rest);
    },
  };
  return { fetched, platforms: answered };
}

/** One worker for several rounds, as in production: what it learnt in one round it still knows. */
function oneWorker(platforms: Platforms) {
  const worker = createWorker({
    db,
    platforms,
    paths,
    box,
    settings: { ...settings, concurrency: 1 },
    log: () => {},
  });
  return async () => {
    while (worker.tick() > 0) await worker.idle();
  };
}

const arrears = () => new JobFailure("asr_quota_exceeded", "百炼返回 HTTP 400（Arrearage）");
const outOfBalance = () => new JobFailure("asr_quota_exceeded", "硅基流动返回 HTTP 402");

test("once every recognizer a person set up refuses for the account, the rest of their queue fails at once without fetching; another person's does not", async () => {
  const savedAt = new Date(Date.now() - 60_000);
  configure("asr_primary", "u-primary", "siliconflow", "u", savedAt);
  configure("asr_backup", "u-backup", "siliconflow", "u", savedAt);
  db.insert(user).values({ id: "w", name: "w", email: "w@example.test" }).run();
  configure("asr_primary", "w-primary", "siliconflow", "w", savedAt);
  configure("asr_backup", "w-backup", "siliconflow", "w", savedAt);
  const { fetched, platforms } = answering({ "u-primary": arrears(), "u-backup": outOfBalance() });
  const t = Date.now() - 10_000;
  const first = queueVideo("v1", t);
  const rest = [queueVideo("v2", t + 1), queueVideo("v3", t + 2)];
  addVideo("w1", undefined, undefined, "w");
  const friend = enqueueJob(db, { videoId: "w1", userId: "w", kind: "transcribe" }, t + 3);

  await oneWorker(platforms)();

  expect(findJob(db, first)).toMatchObject({ state: "failed", errorCode: "asr_quota_exceeded" });
  for (const jobId of rest) {
    expect(findJob(db, jobId)).toMatchObject({
      state: "failed",
      errorCode: "asr_quota_exceeded",
      // Each slot's own reason, as the job that was tried got them.
      errorDetail: "百炼返回 HTTP 400（Arrearage）；硅基流动返回 HTTP 402",
    });
  }
  expect(findJob(db, friend)?.state).toBe("succeeded");
  expect(fetched.sort()).toEqual(["bilibili:v1", "bilibili:w1"]);
});

test("the refusals hold back only what was queued before them, and only until a slot is saved again", async () => {
  const savedAt = new Date(Date.now() - 60_000);
  configure("asr_primary", "u-primary", "siliconflow", "u", savedAt);
  configure("asr_backup", "u-backup", "siliconflow", "u", savedAt);
  const answers: Record<string, JobFailure | undefined> = {
    "u-primary": new JobFailure("asr_auth_failed", "百炼拒绝了 Key"),
    "u-backup": outOfBalance(),
  };
  const { fetched, platforms } = answering(answers);
  const run = oneWorker(platforms);
  const t = Date.now() - 10_000;
  queueVideo("v1", t);
  const held = queueVideo("v2", t + 1);
  await run();
  // The code is the last slot's: the one the job that was tried ended with.
  expect(findJob(db, held)).toMatchObject({
    state: "failed",
    errorCode: "asr_quota_exceeded",
    errorDetail: "百炼拒绝了 Key；硅基流动返回 HTTP 402",
  });
  expect(fetched).toEqual(["bilibili:v1"]);

  // Asked for after the refusals (重新转录 once topped up): tried, and refused again.
  const asked = queueVideo("v3", Date.now() + 1_000);
  await run();
  expect(findJob(db, asked)).toMatchObject({
    errorDetail: "百炼拒绝了 Key；硅基流动返回 HTTP 402",
  });
  expect(fetched).toEqual(["bilibili:v1", "bilibili:v3"]);

  // The backup saved again, its account topped up: what was queued before is tried, and works.
  answers["u-backup"] = undefined;
  const backup = providerRow(db, "u", "asr_backup");
  if (backup) saveProviderRow(db, { ...backup, updatedAt: new Date() });
  const waiting = queueVideo("v4", t + 2);
  await run();
  expect(findJob(db, waiting)?.state).toBe("succeeded");
  expect(fetched).toContain("bilibili:v4");
});

test("a transcript the backup made says why the primary was left, and the refused slot says so until it works again", async () => {
  configure("asr_primary", "u-primary");
  configure("asr_backup", "u-backup");
  const answers: Record<string, JobFailure | undefined> = { "u-primary": arrears() };
  const { platforms } = answering(answers);
  const run = oneWorker(platforms);
  const refusedOf = (slot: ProviderSlot) => providerRow(db, "u", slot)?.refusedDetail ?? null;

  queueVideo("v1", Date.now() - 1_000);
  await run();
  expect(findTranscript(db, "v1")?.backupBecause).toBe("百炼返回 HTTP 400（Arrearage）");
  expect(refusedOf("asr_primary")).toBe("百炼返回 HTTP 400（Arrearage）");
  expect(providerRow(db, "u", "asr_primary")?.refusedAt).toBeInstanceOf(Date);
  expect(refusedOf("asr_backup")).toBeNull();

  // Topped up: the primary works again, its transcript is its own and the note is gone.
  answers["u-primary"] = undefined;
  queueVideo("v2", Date.now() + 1_000);
  await run();
  expect(findTranscript(db, "v2")?.backupBecause).toBeNull();
  expect(refusedOf("asr_primary")).toBeNull();
});

test("a slot that only timed out is not marked as refused, and saving a slot clears what refused it", async () => {
  configure("asr_primary", "u-primary");
  configure("asr_backup", "u-backup");
  const { platforms } = answering({
    "u-primary": new JobFailure("asr_failed", "百炼响应超时"),
    "u-backup": outOfBalance(),
  });
  queueVideo("v1", Date.now() - 1_000);
  await oneWorker(platforms)();
  expect(providerRow(db, "u", "asr_primary")?.refusedDetail).toBeNull();
  expect(providerRow(db, "u", "asr_backup")?.refusedDetail).toBe("硅基流动返回 HTTP 402");

  const backup = providerRow(db, "u", "asr_backup");
  if (backup) saveProviderRow(db, { ...backup, updatedAt: new Date() });
  expect(providerRow(db, "u", "asr_backup")?.refusedDetail).toBeNull();
});

test("one recognizer refused for the account while another failed for some other reason holds nothing back", async () => {
  configure("asr_primary", "u-primary");
  configure("asr_backup", "u-backup");
  const answers: Record<string, JobFailure | undefined> = {
    "u-primary": arrears(),
    "u-backup": outOfBalance(),
  };
  const { fetched, platforms } = answering(answers);
  const run = oneWorker(platforms);
  const t = Date.now() - 10_000;
  queueVideo("v1", t);
  await run();

  // Asked for again, the primary now only times out: it is not refusing any more.
  answers["u-primary"] = new JobFailure("asr_failed", "百炼请求超时");
  queueVideo("v2", Date.now() + 1_000);
  await run();
  // So what was queued before all of it is tried all the same.
  const older = queueVideo("v3", t + 1);
  await run();
  expect(findJob(db, older)?.errorDetail).toBe("百炼请求超时；硅基流动返回 HTTP 402");
  expect(fetched.sort()).toEqual(["bilibili:v1", "bilibili:v2", "bilibili:v3"]);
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

test("speakers are told apart only where the person turned it on for the slot, and never for a 学丞 lesson", async () => {
  configure("asr_primary", "good-key");
  const asked: (boolean | undefined)[] = [];
  const platforms = fakePlatforms();
  const run = () =>
    runAll({
      ...platforms,
      async transcribe(audio, ...rest) {
        asked.push(audio.speakers);
        return platforms.transcribe(audio, ...rest);
      },
    });
  const lesson = (id: string) => {
    addVideo(id, `https://img.ixuecheng.cn/upload/videos/2026/10/${id}.mp4`, "xuecheng");
    enqueueJob(db, { videoId: id, userId: "u", kind: "transcribe" });
  };

  // Off unless turned on: a talk is recognised as one voice too.
  queueVideo("talk-1");
  await run();
  // Turned on for the slot: a talk has its speakers told apart, a lesson still does not.
  db.update(providerSettings).set({ speakers: true }).run();
  queueVideo("talk-2");
  await run();
  lesson("lesson-1");
  await run();
  expect(asked).toEqual([false, true, false]);
});

test("a fetch that names no title keeps the title the import came with, and learns the length", async () => {
  configure("asr_primary", "good-key");
  configure("llm", "good-key-llm");
  queueVideo("lesson");
  updateVideo(db, "lesson", { title: "第三讲 现金流量表" });
  const platforms = fakePlatforms();
  await runAll({
    ...platforms,
    fetchMedia: async (...args) => ({ ...(await platforms.fetchMedia(...args)), title: null }),
  });
  expect(videoById(db, "lesson")?.title).toBe("第三讲 现金流量表");
  expect(videoById(db, "lesson")?.durationMs).toBeGreaterThan(0);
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

test("a platform is asked only when the server holds no audio of the video", async () => {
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
  // Bilibili too: transcribing again downloads nothing, and still works once the video is gone
  // from Bilibili.
  expect(await transcribe("bili")).toBe("source bilibili:bili");
  expect(await transcribe("bili")).toBe(kept("bili"));

  // Deleted (or past its retention): there is nothing left but the platform itself.
  for (const id of ["pasted", "bili"]) clearAudio(db, paths, { userId: "u", videoId: id });
  expect(await transcribe("pasted")).toBe("source douyin:pasted");
  expect(await transcribe("bili")).toBe("source bilibili:bili");
});

test("audio fetched for a transcription that then fails is kept: the next attempt does not fetch again", async () => {
  configure("asr_primary", "good");
  const platforms = fakePlatforms();
  const read: string[] = [];
  const attempt = async (transcribe: Platforms["transcribe"]) => {
    const jobId = enqueueJob(db, { videoId: "v", userId: "u", kind: "transcribe" });
    await runAll({
      ...platforms,
      fetchMedia(input, workDir, signal, onProgress) {
        read.push(input.kind === "source" ? `source ${input.source.sourceKey}` : input.path);
        return platforms.fetchMedia(input, workDir, signal, onProgress);
      },
      transcribe,
    });
    return findJob(db, jobId);
  };
  addVideo();
  const waiting = join(paths.sources, "v", "audio.mp3");

  // The provider has a bad day: the audio is not thrown away with the job's scratch space.
  const failed = await attempt(async () => {
    throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
  });
  expect(failed).toMatchObject({ state: "failed", errorCode: "asr_failed" });
  expect(existsSync(waiting)).toBe(true);
  expect(readdirSync(paths.work)).toEqual([]);

  // Again: read from where it waited, then kept like any transcribed audio.
  expect((await attempt(platforms.transcribe))?.state).toBe("succeeded");
  expect(read).toEqual(["source bilibili:v", waiting]);
  expect(existsSync(join(paths.sources, "v"))).toBe(false);
  expect(readdirSync(join(paths.media, "v"))).toEqual(["audio.mp3"]);
});

test("a job handed back at shutdown leaves its fetched audio for whoever takes it next", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const held = hold();
  const { worker } = makeWorker(recognisingWhen(held));
  worker.tick();
  await until(() => held.state.waiting === 1, "the job is recognising");
  await worker.stop();
  expect(findJob(db, jobId)?.state).toBe("queued");
  expect(readdirSync(join(paths.sources, "v"))).toEqual(["audio.mp3"]);
});

test("an upload whose transcription fails keeps its original, and nothing beside it", async () => {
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
  mkdirSync(join(paths.sources, "up"), { recursive: true });
  writeFileSync(join(paths.sources, "up", "talk.mp4"), "original");
  enqueueJob(db, { videoId: "up", userId: "u", kind: "transcribe" });
  await runAll(
    fakePlatforms({
      async transcribe() {
        throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
      },
    }),
  );
  expect(latestJobs(db, ["up"], "transcribe").get("up")?.state).toBe("failed");
  expect(readdirSync(join(paths.sources, "up"))).toEqual(["talk.mp4"]);
});

test("recognition settings removed while the media was being fetched: the job says so", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const platforms = fakePlatforms();
  await runAll({
    ...platforms,
    fetchMedia(...args) {
      deleteProviderRow(db, "u", "asr_primary");
      return platforms.fetchMedia(...args);
    },
  });
  expect(findJob(db, jobId)).toMatchObject({ state: "failed", errorCode: "asr_not_configured" });
});

test("a video deleted while its transcription fails keeps no audio behind", async () => {
  configure("asr_primary", "good");
  queueVideo();
  await runAll(
    fakePlatforms({
      async transcribe() {
        deleteVideo(db, "u", "v");
        throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
      },
    }),
  );
  expect(videoById(db, "v")).toBeUndefined();
  expect(existsSync(join(paths.sources, "v"))).toBe(false);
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

// Root ignores directory permissions, so there is no way to make the scratch directory fail.
test.skipIf(process.getuid?.() === 0)(
  "a job whose scratch directory cannot be made fails, and nothing keeps renewing its lease",
  async () => {
    configure("asr_primary", "good");
    const jobId = queueVideo();
    let clockReads = 0;
    const worker = createWorker({
      db,
      platforms: fakePlatforms(),
      paths,
      box,
      settings: { ...settings, renewEveryMs: 5 },
      now: () => {
        clockReads++;
        return Date.now();
      },
      log: () => {},
    });
    // What a full disk does: nothing can be created under work/.
    chmodSync(paths.work, 0o555);
    try {
      worker.tick();
      await worker.idle();
    } finally {
      chmodSync(paths.work, 0o755);
    }
    expect(findJob(db, jobId)).toMatchObject({
      state: "failed",
      errorCode: "internal",
      leaseOwner: null,
    });
    // The renewal timer reads the clock every 5 ms for as long as it lives.
    const reads = clockReads;
    await Bun.sleep(40);
    expect(clockReads).toBe(reads);
  },
);

test("a cover round that cannot even start is one log line, never a rejection", async () => {
  const { worker, lines } = makeWorker(fakePlatforms());
  // The round's first query fails, as it does when the database is busy past its timeout.
  db.$client.close();
  try {
    await expect(worker.fillCovers()).resolves.toBeUndefined();
    expect(lines.filter((line) => line.startsWith("cover round failed"))).toHaveLength(1);
  } finally {
    db = openDatabase(":memory:");
  }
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

// ---------------------------------------------------------------- text first, speakers later

/** Speakers that follow the text, with the test deciding when and with what. */
function speakersLater() {
  let resolve: (segments: SegmentInput[] | null) => void = () => {};
  const ready = new Promise<SegmentInput[] | null>((r) => {
    resolve = r;
  });
  const handle = { cancelled: 0 };
  const cancel = () => {
    handle.cancelled++;
    resolve(null);
  };
  return { speakers: { ready, cancel }, arrive: resolve, handle };
}

const SPOKEN: SegmentInput[] = [
  { startMs: 0, endMs: 4_000, text: "你今天讲什么？", speaker: 0 },
  { startMs: 4_000, endMs: 9_000, text: "讲机器学习。", speaker: 1 },
];

/** A platform whose recognizer hands the text over at once and the speakers when told to. */
function textFirst(overrides: Partial<Platforms> = {}) {
  const base = fakePlatforms();
  const later = speakersLater();
  const platforms: Platforms = {
    ...base,
    async transcribe(audio, credentials, signal, onProgress) {
      return {
        ...(await base.transcribe(audio, credentials, signal, onProgress)),
        speakers: later.speakers,
      };
    },
    ...overrides,
  };
  return { platforms, ...later };
}

function makeWorker(platforms: Platforms, overrides: Partial<WorkerSettings> = {}) {
  const lines: string[] = [];
  const worker = createWorker({
    db,
    platforms,
    paths,
    box,
    settings: { ...settings, ...overrides },
    log: (line) => lines.push(line),
  });
  return { worker, lines };
}

async function until(done: () => boolean, what: string) {
  for (let waited = 0; !done(); waited++) {
    if (waited > 3_000) throw new Error(`timed out waiting until ${what}`);
    await Bun.sleep(1);
  }
}

const speakersOf = () => allSegments(db, "v").map((segment) => segment.speaker);

test("the text is stored without waiting for the speakers; they are added when they arrive", async () => {
  configure("asr_primary", "good");
  configure("llm", "good");
  const jobId = queueVideo();
  const { platforms, arrive } = textFirst();
  const { worker, lines } = makeWorker(platforms);

  worker.tick();
  await until(() => findJob(db, jobId)?.state === "succeeded", "the transcript is stored");
  // Readable now: the job is over, the text is in, and it says speakers are still to come.
  const first = findTranscript(db, "v");
  expect(first).toMatchObject({ revision: 1, segmentCount: 4 });
  expect(first && speakersPending(first)).toBe(true);
  expect(speakersOf()).toEqual([undefined, undefined, undefined, undefined]);
  expect(latestJobs(db, ["v"], "notes").get("v")?.state).toBe("queued");

  arrive(SPOKEN);
  await worker.idle();
  const second = findTranscript(db, "v");
  expect(second).toMatchObject({ revision: 2, segmentCount: 2, engine: first?.engine });
  expect(second && speakersPending(second)).toBe(false);
  expect(speakersOf()).toEqual([0, 1]);
  expect(lines.some((line) => line.includes("speakers for video v: added to 2 segments"))).toBe(
    true,
  );

  // The notes job that was waiting in the queue reads the transcript with its speakers.
  while (worker.tick() > 0) await worker.idle();
  expect(findNotes(db, "v")).toMatchObject({ edited: false, transcriptRevision: 2 });
});

test("speakers that come to nothing leave the transcript as it is", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const { platforms, arrive } = textFirst();
  const { worker } = makeWorker(platforms);
  worker.tick();
  await until(() => findJob(db, jobId)?.state === "succeeded", "the transcript is stored");
  arrive(null);
  await worker.idle();
  const transcript = findTranscript(db, "v");
  expect(transcript).toMatchObject({ revision: 1, segmentCount: 4 });
  expect(transcript && speakersPending(transcript)).toBe(false);
});

test("a transcript replaced in the meantime is not touched by speakers that arrive late", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const { platforms, arrive } = textFirst();
  const { worker } = makeWorker(platforms);
  worker.tick();
  await until(() => findJob(db, jobId)?.state === "succeeded", "the transcript is stored");
  // Transcribed again (or imported) before the first run's speakers came in.
  const newer = [{ startMs: 0, endMs: 1_000, text: "新的一版" }];
  recordTranscript(
    db,
    { id: "v", userId: "u" },
    { origin: "asr", engine: "other", language: null, segments: newer },
  );
  arrive(SPOKEN);
  await worker.idle();
  expect(findTranscript(db, "v")).toMatchObject({ revision: 2, engine: "other", segmentCount: 1 });
  expect(allSegments(db, "v").map((segment) => segment.text)).toEqual(["新的一版"]);
});

test("speakers of an earlier run do not land on a newer one that is waiting for its own", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const { platforms, arrive } = textFirst();
  const { worker } = makeWorker(platforms);
  worker.tick();
  await until(() => findJob(db, jobId)?.state === "succeeded", "the transcript is stored");
  // Transcribed again; the second run's text is in and its own speakers are still to come.
  const newer = [{ startMs: 0, endMs: 1_000, text: "新的一版" }];
  recordTranscript(
    db,
    { id: "v", userId: "u" },
    { origin: "asr", engine: "other", language: null, segments: newer, speakersPending: true },
  );
  arrive(SPOKEN);
  await worker.idle();
  const transcript = findTranscript(db, "v");
  expect(transcript).toMatchObject({ revision: 2, engine: "other", segmentCount: 1 });
  expect(transcript && speakersPending(transcript)).toBe(true);
});

test("a worker that stops calls off the speakers and takes back the 'still to come'", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const { platforms, handle } = textFirst();
  const { worker } = makeWorker(platforms);
  worker.tick();
  await until(() => findJob(db, jobId)?.state === "succeeded", "the transcript is stored");
  await worker.stop();
  expect(handle.cancelled).toBe(1);
  const transcript = findTranscript(db, "v");
  expect(transcript).toMatchObject({ revision: 1 });
  expect(transcript && speakersPending(transcript)).toBe(false);
});

test("a result that cannot be stored calls off its speakers", async () => {
  configure("asr_primary", "good");
  queueVideo();
  const { platforms, handle } = textFirst();
  const transcribe = platforms.transcribe;
  await runAll({
    ...platforms,
    async transcribe(audio, credentials, signal, onProgress) {
      // The queue gave the job to another worker while this one was recognising.
      const later = Date.now() + settings.leaseMs + 1;
      requeueExpiredLeases(db, later);
      claimNextJob(db, "other-worker", settings.leaseMs, later);
      return transcribe(audio, credentials, signal, onProgress);
    },
  });
  expect(findTranscript(db, "v")).toBeUndefined();
  expect(handle.cancelled).toBe(1);
});

test("notes being written when the speakers arrive start over from the new transcript", async () => {
  configure("asr_primary", "good");
  configure("llm", "good");
  const jobId = queueVideo();
  const base = fakePlatforms();
  const calls: { speakers: (number | undefined)[]; aborted: () => boolean }[] = [];
  let finishFirst: () => void = () => {};
  const { platforms, arrive } = textFirst({
    async writeNotes(input, credentials, signal, onProgress, live) {
      const call = calls.length;
      calls.push({ speakers: input.segments.map((s) => s.speaker), aborted: () => signal.aborted });
      if (call === 0) {
        live?.onDraft?.("## 写到一半");
        // Written from the text without speakers, and still at it when they arrive.
        await new Promise<void>((resolve, reject) => {
          finishFirst = resolve;
          signal.addEventListener("abort", () => reject(new JobFailure("canceled")));
        });
      }
      return base.writeNotes(input, credentials, signal, onProgress);
    },
  });
  const { worker } = makeWorker(platforms);
  worker.tick();
  await until(() => findJob(db, jobId)?.state === "succeeded", "the transcript is stored");
  worker.tick();
  await until(() => calls.length === 1, "the notes are being written");
  arrive(SPOKEN);
  await until(() => findTranscript(db, "v")?.revision === 2, "the speakers are stored");
  // The job notices within its next look (a second) and starts over without being told.
  await worker.idle();
  expect(calls.map((call) => call.speakers)).toEqual([
    [undefined, undefined, undefined, undefined],
    [0, 1],
  ]);
  expect(calls[0]?.aborted()).toBe(true);
  expect(findNotes(db, "v")).toMatchObject({ transcriptRevision: 2, edited: false });
  const notesJobs = db.$client
    .query("select count(*) as n from jobs where kind = 'notes'")
    .get() as { n: number };
  expect(notesJobs.n).toBe(1);
  expect(latestJobs(db, ["v"], "notes").get("v")).toMatchObject({
    state: "succeeded",
    draft: null,
  });
  void finishFirst;
});

test("notes finished just as the transcript was replaced are not saved stale: the job starts over", async () => {
  configure("llm", "good");
  addVideo();
  const row = { id: "v", userId: "u" };
  const plain = [{ startMs: 0, endMs: 1_000, text: "你好吗？很好。" }];
  recordTranscript(db, row, { origin: "asr", engine: null, language: null, segments: plain });
  const base = fakePlatforms();
  const seen: (number | undefined)[][] = [];
  await runAll({
    ...base,
    async writeNotes(input, credentials, signal, onProgress) {
      seen.push(input.segments.map((s) => s.speaker));
      // The transcript is replaced while the first notes are on their way back: too late for the
      // job's once-a-second look.
      if (seen.length === 1) {
        recordTranscript(db, row, {
          origin: "asr",
          engine: null,
          language: null,
          segments: SPOKEN,
        });
      }
      return base.writeNotes(input, credentials, signal, onProgress);
    },
  });
  expect(seen).toEqual([[undefined], [0, 1]]);
  expect(findNotes(db, "v")).toMatchObject({ transcriptRevision: 2 });
});

test("recognition does not wait for the cover, and the job does not end before the cover is in", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const base = fakePlatforms();
  let coverArrives: () => void = () => {};
  const coverHeld = new Promise<void>((resolve) => {
    coverArrives = resolve;
  });
  let recognising = false;
  const { worker } = makeWorker({
    ...base,
    async fetchCover(url, destDir, signal) {
      await coverHeld;
      return base.fetchCover(url, destDir, signal);
    },
    async transcribe(audio, credentials, signal, onProgress) {
      recognising = true;
      return base.transcribe(audio, credentials, signal, onProgress);
    },
  });
  worker.tick();
  await until(() => recognising, "recognition has started");
  await Bun.sleep(20);
  expect(findJob(db, jobId)?.state).toBe("running");
  expect(videoById(db, "v")?.coverAt).toBeNull();
  coverArrives();
  await worker.idle();
  expect(findJob(db, jobId)?.state).toBe("succeeded");
  expect(videoById(db, "v")?.coverAt).not.toBeNull();
});

test("a started worker takes a job's successor the moment the job ends, not at its next look", async () => {
  configure("asr_primary", "good");
  configure("llm", "good");
  const jobId = queueVideo();
  // A look once a minute: only the job ending can be what claims the notes.
  const { worker, lines } = makeWorker(fakePlatforms(), { pollEveryMs: 60_000 });
  worker.start();
  try {
    await until(() => findJob(db, jobId)?.state === "succeeded", "the transcript is stored");
    await until(
      () => latestJobs(db, ["v"], "notes").get("v")?.state === "succeeded",
      "the notes are written",
    );
  } finally {
    await worker.stop();
  }
  // Where the time went is in the log, without a title or a word of the text.
  const done = lines.find((line) => line.includes(`job ${jobId} (transcribe) succeeded in `));
  expect(done).toMatch(/: \d+\.\d min, fetch \d+\.\ds, recognize \d+\.\ds, 4 segments$/);
});

// ---------------------------------------------------------------- shutdown

/** Something a fake recognizer waits on: until the test lets go, or until its job is aborted. */
function hold() {
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { waiting: 0, abortedAt: null as number | null };
  const wait = (signal: AbortSignal) => {
    state.waiting++;
    return new Promise<void>((resolve, reject) => {
      void released.then(resolve);
      signal.addEventListener("abort", () => {
        state.abortedAt ??= performance.now();
        reject(new JobFailure("canceled"));
      });
    });
  };
  return { wait, release, state };
}

/** Platforms whose recognizer waits on `held` before answering as usual. */
function recognisingWhen(held: ReturnType<typeof hold>): Platforms {
  const base = fakePlatforms();
  return {
    ...base,
    async transcribe(audio, credentials, signal, onProgress) {
      await held.wait(signal);
      return base.transcribe(audio, credentials, signal, onProgress);
    },
  };
}

test("a worker told to stop lets its running job finish, takes no new one, and stays alive meanwhile", async () => {
  configure("asr_primary", "good");
  const first = queueVideo("v1", Date.now() - 1_000);
  const second = queueVideo("v2");
  const held = hold();
  const { worker } = makeWorker(recognisingWhen(held), { concurrency: 1, heartbeatEveryMs: 5 });
  worker.start();
  await until(() => held.state.waiting === 1, "the first job is recognising");
  const askedAt = performance.now();
  const stopped = worker.stop({ drainMs: 3_000 });

  const beat = latestHeartbeat(db)?.getTime() ?? 0;
  await Bun.sleep(40);
  expect(latestHeartbeat(db)?.getTime() ?? 0).toBeGreaterThan(beat);
  expect(findJob(db, first)?.state).toBe("running");
  expect(held.state.abortedAt).toBeNull();

  held.release();
  await stopped;
  // Done as soon as the job was, not when the time was up.
  expect(performance.now() - askedAt).toBeLessThan(2_500);
  expect(findJob(db, first)?.state).toBe("succeeded");
  expect(findTranscript(db, "v1")?.segmentCount).toBe(4);
  expect(findJob(db, second)).toMatchObject({ state: "queued", attempt: 0 });
  expect(held.state.waiting).toBe(1);
});

test.each([
  ["at once when it has no time to drain", undefined, 0],
  ["when its time to drain is up", { drainMs: 80 }, 70],
] as const)(
  "a stopping worker aborts a running job and hands it back %s",
  async (_, options, atLeastMs) => {
    configure("asr_primary", "good");
    const jobId = queueVideo();
    const held = hold();
    const { worker } = makeWorker(recognisingWhen(held));
    worker.tick();
    await until(() => held.state.waiting === 1, "the job is recognising");
    const askedAt = performance.now();
    await worker.stop(options);
    expect((held.state.abortedAt ?? 0) - askedAt).toBeGreaterThanOrEqual(atLeastMs);
    expect(findJob(db, jobId)).toMatchObject({ state: "queued", attempt: 0, leaseOwner: null });
    expect(findTranscript(db, "v")).toBeUndefined();
  },
);

test("asking a draining worker to stop a second time ends the wait", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const held = hold();
  const { worker } = makeWorker(recognisingWhen(held));
  worker.tick();
  await until(() => held.state.waiting === 1, "the job is recognising");
  const first = worker.stop({ drainMs: 60_000 });
  await Bun.sleep(20);
  expect(held.state.abortedAt).toBeNull();
  await worker.stop({ drainMs: 60_000 });
  await first;
  expect(findJob(db, jobId)).toMatchObject({ state: "queued", attempt: 0 });
});

test("speakers a job leaves behind while the worker drains are called off only after the jobs", async () => {
  configure("asr_primary", "good");
  const quickJob = queueVideo("v");
  const slowJob = queueVideo("slow");
  const quick = hold();
  const slow = hold();
  const later = speakersLater();
  const base = fakePlatforms();
  const { worker } = makeWorker({
    ...base,
    async transcribe(audio, credentials, signal, onProgress) {
      const mine = audio.path.includes(slowJob) ? slow : quick;
      await mine.wait(signal);
      const text = await base.transcribe(audio, credentials, signal, onProgress);
      return mine === quick ? { ...text, speakers: later.speakers } : text;
    },
  });
  worker.tick();
  await until(() => quick.state.waiting + slow.state.waiting === 2, "both are recognising");
  const stopped = worker.stop({ drainMs: 4_000 });
  // The first job's text comes in while the worker waits for the second, and then its speakers.
  quick.release();
  await until(() => findJob(db, quickJob)?.state === "succeeded", "the first text is stored");
  later.arrive(SPOKEN);
  await until(() => findTranscript(db, "v")?.revision === 2, "its speakers are stored");
  expect(speakersOf()).toEqual([0, 1]);
  slow.release();
  await stopped;
  expect(findJob(db, slowJob)?.state).toBe("succeeded");
  expect(later.handle.cancelled).toBe(0);
});

// ---------------------------------------------------------------- slots per kind

test("a video's notes are written while another video is still being transcribed", async () => {
  configure("asr_primary", "good");
  configure("llm", "good");
  queueVideo("a", Date.now() - 2_000);
  const second = queueVideo("b", Date.now() - 1_000);
  const held = hold();
  const base = fakePlatforms();
  // One transcription at a time: the second video takes the slot the first one leaves, and
  // stays in it.
  const { worker } = makeWorker(
    {
      ...base,
      async transcribe(audio, credentials, signal, onProgress) {
        if (audio.path.includes(second)) await held.wait(signal);
        return base.transcribe(audio, credentials, signal, onProgress);
      },
    },
    { concurrency: 1, notesConcurrency: 1, pollEveryMs: 60_000 },
  );
  worker.start();
  try {
    await until(
      () => latestJobs(db, ["a"], "notes").get("a")?.state === "succeeded",
      "the first video's notes are written",
    );
    expect(findJob(db, second)?.state).toBe("running");
    expect(held.state.waiting).toBe(1);
  } finally {
    held.release();
    await worker.stop();
  }
});

test("each kind of job keeps to its own number of slots", async () => {
  configure("asr_primary", "good");
  configure("llm", "good");
  // Three transcriptions for two slots, two notes jobs for one.
  const transcriptions = ["t1", "t2", "t3"].map((id, i) => queueVideo(id, Date.now() - 3_000 + i));
  const noted = ["n1", "n2"];
  for (const id of noted) {
    addVideo(id);
    const segments = [{ startMs: 0, endMs: 1_000, text: "一" }];
    recordTranscript(
      db,
      { id, userId: "u" },
      { origin: "asr", engine: null, language: null, segments },
    );
  }
  const held = hold();
  const base = fakePlatforms();
  const { worker } = makeWorker(
    {
      ...base,
      async transcribe(audio, credentials, signal, onProgress) {
        await held.wait(signal);
        return base.transcribe(audio, credentials, signal, onProgress);
      },
      async writeNotes(input, credentials, signal, onProgress) {
        await held.wait(signal);
        return base.writeNotes(input, credentials, signal, onProgress);
      },
    },
    { concurrency: 2, notesConcurrency: 1 },
  );
  try {
    expect(worker.tick()).toBe(3);
    await until(() => held.state.waiting === 3, "two transcriptions and one notes job are at work");
    expect(transcriptions.map((id) => findJob(db, id)?.state)).toEqual([
      "running",
      "running",
      "queued",
    ]);
    const notesStates = noted.map((id) => latestJobs(db, [id], "notes").get(id)?.state);
    expect(notesStates.sort()).toEqual(["queued", "running"]);
    // Nothing more fits, however often the queue is looked at.
    expect(worker.tick()).toBe(0);
  } finally {
    await worker.stop();
  }
});

// ---------------------------------------------------------------- progress

test("progress is saved now and then, always ends on the newest number, and stops with the job", async () => {
  configure("asr_primary", "good");
  const jobId = queueVideo();
  const held = hold();
  const EVERY_MS = 60;
  // Every write the worker makes to a job goes through this handle.
  let updates = 0;
  const watched = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "update") updates++;
      return Reflect.get(target, property, receiver);
    },
  });
  const steady = { writes: 0, tookMs: 0, saved: new Set<number>() };
  let burstAt = 0;
  let report: (percent: number) => void = () => {};
  const worker = createWorker({
    db: watched,
    platforms: fakePlatforms({
      async transcribe(_audio, _credentials, signal, onProgress) {
        report = onProgress;
        // A report every few milliseconds for a while.
        const before = updates;
        const startedAt = performance.now();
        for (let percent = 1; percent <= 30; percent++) {
          onProgress(percent);
          await Bun.sleep(5);
          steady.saved.add(findJob(db, jobId)?.progress ?? -1);
        }
        steady.writes = updates - before;
        steady.tookMs = performance.now() - startedAt;
        // Then four chunks come back in the same moment, and a long one keeps the job waiting.
        for (const percent of [40, 60, 80, 99]) onProgress(percent);
        burstAt = performance.now();
        await held.wait(signal);
        // One more report is saved, the next one arrives right behind it and has to wait its
        // turn, and the provider fails before that turn comes.
        onProgress(100);
        await until(() => findJob(db, jobId)?.progress === 100, "the report is saved");
        onProgress(42);
        throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
      },
    }),
    paths,
    box,
    settings: { ...settings, progressEveryMs: EVERY_MS },
    log: () => {},
  });
  worker.tick();
  await until(() => held.state.waiting === 1, "the job is recognising");
  // Thirty reports were not thirty writes: one per interval (the cover and a lease renewal may
  // have been written in that time too), and the number on show moved on while they came.
  expect(steady.writes).toBeLessThanOrEqual(Math.ceil(steady.tookMs / EVERY_MS) + 3);
  expect(steady.saved.size).toBeGreaterThanOrEqual(2);

  // The last number of the burst is not lost for arriving too soon after another.
  await until(() => findJob(db, jobId)?.progress === 99, "the newest number is saved");
  expect(performance.now() - burstAt).toBeLessThan(1_000);
  expect(findJob(db, jobId)).toMatchObject({ state: "running", stage: "transcribing" });

  // Reporting the number that is already saved writes nothing.
  const settled = updates;
  for (let waited = 0; waited < EVERY_MS * 3; waited += 5) {
    report(99.2);
    await Bun.sleep(5);
  }
  expect(updates).toBe(settled);

  held.release();
  await worker.idle();
  expect(findJob(db, jobId)).toMatchObject({ state: "failed", progress: 100 });
  const written = updates;
  await Bun.sleep(EVERY_MS * 3);
  expect(updates).toBe(written);
});

// ---------------------------------------------------------------- text so far

/** Eight sentences of four seconds each, as a recognizer would hand them over. */
const SAID: SegmentInput[] = Array.from({ length: 8 }, (_, i) => ({
  startMs: i * 4_000,
  endMs: (i + 1) * 4_000,
  text: `第 ${i + 1} 句。`,
}));

/** What the owner can read of video `v` while it is recognised, and every row kept for it. */
const textSoFar = () => readTextSoFar(db, "u", "v", 0, 10_000);
const readable = () => textSoFar().segments.map((s) => s.text);
const sentencesKept = () =>
  db
    .select()
    .from(transcriptSoFar)
    .all()
    .filter((row) => row.idx >= 0);

/**
 * Recognizers under the test's control, one per call (the primary, then the backup): each waits
 * on its own `held`, hands over what the test tells it to, and then answers as the fake does or
 * fails if the test says so.
 */
function recognising() {
  const base = fakePlatforms();
  const calls: { key: string; held: ReturnType<typeof hold>; handOver: PartialText }[] = [];
  const failing = new Set<string>();
  const platforms: Platforms = {
    ...base,
    async transcribe(audio, credentials, signal, onProgress, onPartial) {
      const held = hold();
      calls.push({ key: credentials.apiKey, held, handOver: onPartial ?? (() => {}) });
      await held.wait(signal);
      if (failing.has(credentials.apiKey)) throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
      return base.transcribe(audio, credentials, signal, onProgress);
    },
  };
  /** The `n`th recognizer, once it has been started. */
  const call = async (n: number) => {
    await until(() => calls.length > n, `recognizer ${n} is started`);
    return calls[n] as (typeof calls)[number];
  };
  return { platforms, call, failing };
}

test("what is recognised so far can be read while the rest is still out; it is not a transcript, and the transcript takes its place", async () => {
  configure("asr_primary", "good");
  configure("llm", "good");
  const jobId = queueVideo();
  // Every sentence ever put into the text so far is counted, whatever happens to it later.
  db.$client.run("create temp table so_far_writes (n integer not null)");
  db.$client.run("insert into so_far_writes values (0)");
  db.$client.run(
    "create temp trigger so_far_counted after insert on transcript_so_far when new.idx >= 0 " +
      "begin update so_far_writes set n = n + 1; end",
  );
  const writes = () => (db.$client.query("select n from so_far_writes").get() as { n: number }).n;
  const { platforms, call } = recognising();
  const { worker } = makeWorker(platforms);
  worker.tick();
  const { held, handOver } = await call(0);

  // Three sentences and, among them, one that is only white space.
  const [first, second, third, fourth, fifth] = SAID as [
    SegmentInput,
    SegmentInput,
    SegmentInput,
    SegmentInput,
    SegmentInput,
  ];
  const blank = { startMs: 4_000, endMs: 4_000, text: "  " };
  handOver([first, blank, second, third]);
  await until(() => readable().length === 3, "the first sentences can be read");
  expect(readable()).toEqual(["第 1 句。", "第 2 句。", "第 3 句。"]);
  // It is something to read, not a transcript: nothing is stored as one, no notes are asked for,
  // and the job is where it was.
  expect(findTranscript(db, "v")).toBeUndefined();
  expect(allSegments(db, "v")).toEqual([]);
  expect(latestJobs(db, ["v"], "notes").get("v")).toBeUndefined();
  expect(findJob(db, jobId)).toMatchObject({ state: "running", stage: "transcribing" });

  // The recognizer gets further: everything so far is handed over again, only the new is added.
  handOver([first, blank, second, third, fourth, fifth]);
  await until(() => readable().length === 5, "the next sentences can be read");
  expect(textSoFar().segments).toEqual(SAID.slice(0, 5).map((s, index) => ({ index, ...s })));
  expect(writes()).toBe(5);

  held.release();
  await worker.idle();
  // The transcript is there, and the text so far went in the same moment.
  expect(findJob(db, jobId)?.state).toBe("succeeded");
  expect(findTranscript(db, "v")).toMatchObject({ revision: 1, segmentCount: 4 });
  expect(db.select().from(transcriptSoFar).all()).toEqual([]);
  expect(readable()).toEqual([]);
  expect(writes()).toBe(5);
});

test("however often the text grows it is saved now and then, and ends on the newest", async () => {
  configure("asr_primary", "good");
  queueVideo();
  const EVERY_MS = 60;
  const long: SegmentInput[] = Array.from({ length: 30 }, (_, i) => ({
    startMs: i * 1_000,
    endMs: (i + 1) * 1_000,
    text: `${i + 1}。`,
  }));
  const { platforms, call } = recognising();
  const { worker } = makeWorker(platforms, { soFarEveryMs: EVERY_MS });
  worker.tick();
  const { held, handOver } = await call(0);
  // A sentence more every few milliseconds.
  const lengths = new Set<number>();
  const startedAt = performance.now();
  for (let n = 1; n <= long.length; n++) {
    handOver(long.slice(0, n));
    await Bun.sleep(5);
    lengths.add(sentencesKept().length);
  }
  const tookMs = performance.now() - startedAt;
  lengths.delete(0);
  // Thirty hand-overs were a few saves, one per interval, and the text moved on meanwhile.
  expect(lengths.size).toBeGreaterThanOrEqual(2);
  expect(lengths.size).toBeLessThanOrEqual(Math.ceil(tookMs / EVERY_MS) + 1);
  // The last hand-over is not lost for coming too soon after another.
  await until(() => sentencesKept().length === long.length, "the newest text is saved");
  expect(readable()).toEqual(long.map((s) => s.text));
  held.release();
  await worker.idle();
});

test("the backup recognizer starts from nothing: what the primary had got to is gone, and stays gone", async () => {
  configure("asr_primary", "primary-key");
  configure("asr_backup", "backup-key");
  const jobId = queueVideo();
  const { platforms, call, failing } = recognising();
  failing.add("primary-key");
  failing.add("backup-key");
  const { worker } = makeWorker(platforms);
  worker.tick();

  const primary = await call(0);
  expect(primary.key).toBe("primary-key");
  primary.handOver(SAID.slice(0, 3));
  await until(() => readable().length === 3, "the primary's sentences can be read");
  const held = textSoFar().next;
  // One more hand-over, still waiting for its turn to be saved when the primary gives up.
  primary.handOver(SAID.slice(0, 5));
  primary.held.release();

  const backup = await call(1);
  expect(backup.key).toBe("backup-key");
  await until(() => readable().length === 0, "the primary's text is gone");
  // Whatever the primary still hands over, or had waiting, does not come back.
  primary.handOver(SAID.slice(0, 6));
  await Bun.sleep(settings.soFarEveryMs * 4);
  expect(readable()).toEqual([]);
  expect(findJob(db, jobId)?.state).toBe("running");

  // The backup's own text begins at its own beginning; a reader who held the primary's is told.
  const again = [{ startMs: 500, endMs: 3_000, text: "备用认出来的第一句。" }];
  backup.handOver(again);
  await until(() => readable().length === 1, "the backup's sentence can be read");
  expect(readTextSoFar(db, "u", "v", held, 10_000)).toMatchObject({
    fromStart: true,
    segments: [{ index: 0, ...again[0] }],
  });

  // The backup fails as well: the job fails, and nothing of either is left.
  backup.held.release();
  await worker.idle();
  expect(findJob(db, jobId)).toMatchObject({ state: "failed", errorCode: "asr_failed" });
  expect(db.select().from(transcriptSoFar).all()).toEqual([]);
});

test.each([
  [
    "changes a sentence it handed over before",
    [...SAID.slice(0, 2), { ...(SAID[2] as SegmentInput), text: "第 3 句，还没完" }, SAID[3]],
  ],
  ["hands over less than before", SAID.slice(0, 2)],
  [
    "goes back in time",
    [...SAID.slice(0, 3), { startMs: 1_000, endMs: 2_000, text: "插到前面的一句。" }],
  ],
] as [string, SegmentInput[]][])(
  "a recognizer that %s: what can be read stays as it was, never patched",
  async (_, second) => {
    configure("asr_primary", "good");
    const jobId = queueVideo();
    const { platforms, call } = recognising();
    const { worker } = makeWorker(platforms);
    worker.tick();
    const { held, handOver } = await call(0);
    handOver(SAID.slice(0, 3));
    await until(() => readable().length === 3, "the first sentences can be read");
    const before = textSoFar().segments;

    handOver(second);
    await Bun.sleep(settings.soFarEveryMs * 4);
    expect(textSoFar().segments).toEqual(before);
    // Nor does it resume with the next hand-over, proper as that one may be.
    handOver(SAID.slice(0, 6));
    await Bun.sleep(settings.soFarEveryMs * 4);
    expect(textSoFar().segments).toEqual(before);

    // The transcription itself is none the worse for it.
    held.release();
    await worker.idle();
    expect(findJob(db, jobId)?.state).toBe("succeeded");
    expect(findTranscript(db, "v")?.segmentCount).toBe(4);
  },
);

test("调换先后 or deleting 先用 while 先用 is recognizing still gives the other setting its turn, once", async () => {
  for (const change of ["swap", "delete"] as const) {
    db.delete(providerSettings).run();
    configure("asr_primary", "u-primary", "dashscope");
    configure("asr_backup", "u-backup");
    const used: string[] = [];
    const platforms = fakePlatforms();
    const answered: Platforms = {
      ...platforms,
      async transcribe(audio, credentials, ...rest) {
        used.push(credentials.apiKey);
        if (credentials.apiKey === "u-primary") {
          // The person changes the order while 先用 is still at it, and then 先用 fails.
          if (change === "swap") moveSpeechRow(db, box, "u", "asr_primary");
          else removeProviderRow(db, box, "u", "asr_primary");
          throw arrears();
        }
        return platforms.transcribe(audio, credentials, ...rest);
      },
    };
    const v = `v-${change}`;
    queueVideo(v);
    await oneWorker(answered)();
    expect(used).toEqual(["u-primary", "u-backup"]);
    expect(findTranscript(db, v)?.engine).toBe("siliconflow/asr_backup-model");
    if (change === "swap") {
      // The refusal is noted on the setting that was refused, wherever it moved to.
      expect(providerRow(db, "u", "asr_backup")?.refusedDetail).toBe(
        "百炼返回 HTTP 400（Arrearage）",
      );
      expect(providerRow(db, "u", "asr_primary")?.refusedDetail).toBeNull();
    }
  }
});

test("a 先用 saved again while 先用 is recognizing is tried too, and the 兜底 still gets its turn", async () => {
  configure("asr_primary", "u-primary", "dashscope");
  configure("asr_backup", "u-backup");
  const used: string[] = [];
  const platforms = fakePlatforms();
  const answered: Platforms = {
    ...platforms,
    async transcribe(audio, credentials, ...rest) {
      used.push(credentials.apiKey);
      if (credentials.apiKey === "u-primary") {
        // Saved again with a new key meanwhile; that one fails as well.
        deleteProviderRow(db, "u", "asr_primary");
        configure("asr_primary", "u-primary2", "dashscope", "u", new Date(Date.now() + 5));
        throw arrears();
      }
      if (credentials.apiKey === "u-primary2") throw arrears();
      return platforms.transcribe(audio, credentials, ...rest);
    },
  };
  queueVideo("v-resaved");
  await oneWorker(answered)();
  expect(used).toEqual(["u-primary", "u-primary2", "u-backup"]);
  expect(findTranscript(db, "v-resaved")?.engine).toBe("siliconflow/asr_backup-model");
});
