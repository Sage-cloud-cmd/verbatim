import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderSlot } from "@verbatim/contract";
import { JobFailure, type Platforms } from "@verbatim/core";
import {
  claimNextJob,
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
  user,
  videoById,
  videos,
  writeGeneratedNotes,
} from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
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
  mediaRetentionMs: 7 * 86_400_000,
  leaseMs: 60_000,
  renewEveryMs: 1_000,
  pollEveryMs: 1_000,
  heartbeatEveryMs: 1_000,
  cleanupEveryMs: 3_600_000,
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

test("the notes draft is saved while the model writes and gone when the job ends", async () => {
  configure("llm", "good");
  addVideo();
  const segments = [{ startMs: 0, endMs: 1_000, text: "一" }];
  recordTranscript(
    db,
    { id: "v", userId: "u" },
    { origin: "asr", engine: null, language: null, segments },
  );
  const draftNow = () => latestJobs(db, ["v"], "notes").get("v")?.draft ?? null;
  const platforms = fakePlatforms();
  const seen: (string | null)[] = [];
  await runAll({
    ...platforms,
    async writeNotes(input, credentials, signal, onProgress, onDraft) {
      onDraft?.("## 一句话");
      seen.push(draftNow());
      return platforms.writeNotes(input, credentials, signal, onProgress);
    },
  });
  expect(seen).toEqual(["## 一句话"]);
  expect(latestJobs(db, ["v"], "notes").get("v")?.state).toBe("succeeded");
  expect(draftNow()).toBeNull();

  // A failed job keeps no draft either.
  enqueueJob(db, { videoId: "v", userId: "u", kind: "notes" });
  await runAll({
    ...platforms,
    async writeNotes(_input, _credentials, _signal, _onProgress, onDraft) {
      onDraft?.("## 写到一半");
      seen.push(draftNow());
      throw new JobFailure("llm_failed", "断了");
    },
  });
  expect(seen).toEqual(["## 一句话", "## 写到一半"]);
  expect(latestJobs(db, ["v"], "notes").get("v")).toMatchObject({ state: "failed", draft: null });
});
