import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderSlot } from "@verbatim/contract";
import { JobFailure, type Platforms } from "@verbatim/core";
import {
  addSponsoredSeconds,
  type DataPaths,
  type Db,
  dataPaths,
  enqueueJob,
  findJob,
  findNotes,
  findTranscript,
  keyContext,
  latestJobs,
  openDatabase,
  providerSettings,
  SecretBox,
  setSponsorship,
  sponsoredSeconds,
  sponsoredUsage,
  sponsoredUsageIn,
  updateUserRow,
  user,
  videos,
} from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import type { WorkerSettings } from "./config";
import { createWorker } from "./runner";

// Lent keys (`Sponsorship` in the contract) through the real worker: `boss` is the admin who
// lends, `friend` has no keys. The fake recogniser reports 21 seconds of audio for every video.

let dir: string;
let db: Db;
let paths: DataPaths;
const box = new SecretBox(randomBytes(32));

const LENT_ASR = "sk-LENT-asr-0123456789";
const LENT_BACKUP = "sk-LENT-backup-0123456789";
const LENT_LLM = "sk-LENT-llm-0123456789";
const OWN_ASR = "sk-OWN-asr-0123456789";
const AUDIO_SECONDS = 21;
/** The smallest allowance an admin can set: 10 minutes. */
const ALLOWANCE_SECONDS = 600;
const OCTOBER = Date.UTC(2026, 9, 15, 12);
const NOVEMBER = Date.UTC(2026, 10, 1, 0, 0, 1);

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
  dir = mkdtempSync(join(tmpdir(), "verbatim-sponsor-"));
  db = openDatabase(":memory:");
  paths = dataPaths(dir);
  db.insert(user)
    .values({ id: "boss", name: "站长", email: "boss@example.test", role: "admin" })
    .run();
  db.insert(user).values({ id: "friend", name: "朋友", email: "friend@example.test" }).run();
});
afterEach(() => {
  db.$client.close();
  rmSync(dir, { recursive: true, force: true });
});

function giveKey(userId: string, slot: ProviderSlot, apiKey: string) {
  db.insert(providerSettings)
    .values({
      userId,
      slot,
      provider: "siliconflow",
      baseUrl: null,
      model: `${userId}-${slot}`,
      apiKeyCipher: box.seal(apiKey, keyContext(userId, slot)),
      keyHint: "",
      updatedAt: new Date(OCTOBER),
    })
    .run();
}

/** `boss` lends: speech recognition and an LLM unless told otherwise, 10 minutes a month each. */
function lend(slots: ProviderSlot[] = ["asr_primary", "llm"]) {
  const keys = { asr_primary: LENT_ASR, asr_backup: LENT_BACKUP, llm: LENT_LLM };
  for (const slot of slots) giveKey("boss", slot, keys[slot]);
  setSponsorship(db, { sponsorId: "boss", monthlyMinutes: ALLOWANCE_SECONDS / 60 }, OCTOBER);
}

let videoCount = 0;
function queue(userId = "friend", at = OCTOBER): { videoId: string; jobId: string } {
  videoCount += 1;
  const videoId = `v${videoCount}`;
  db.insert(videos)
    .values({
      id: videoId,
      userId,
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/video/BV1ab411c7de",
      sourceKey: `bilibili:${videoId}`,
      title: videoId,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    })
    .run();
  return { videoId, jobId: enqueueJob(db, { videoId, userId, kind: "transcribe" }, at) };
}

/** Fake platforms that remember which key each recognition and each notes call ran on. */
function recording(overrides: Partial<Platforms> = {}) {
  const base = fakePlatforms(overrides);
  const asr: string[] = [];
  const llm: string[] = [];
  const platforms: Platforms = {
    ...base,
    transcribe(audio, credentials, signal, onProgress) {
      asr.push(credentials.apiKey);
      return base.transcribe(audio, credentials, signal, onProgress);
    },
    writeNotes(input, credentials, signal, onProgress, live) {
      llm.push(credentials.apiKey);
      return base.writeNotes(input, credentials, signal, onProgress, live);
    },
  };
  return { platforms, asr, llm };
}

async function runAll(platforms: Platforms, at = OCTOBER) {
  const worker = createWorker({
    db,
    platforms,
    paths,
    box,
    settings,
    now: () => at,
    log: () => {},
  });
  while (worker.tick() > 0) await worker.idle();
}

const used = (userId = "friend", month = "2026-10") => sponsoredSeconds(db, userId, month);

test("a friend without keys is transcribed and gets notes on the lent keys; the audio's length is counted", async () => {
  lend();
  const { videoId, jobId } = queue();
  const { platforms, asr, llm } = recording();
  await runAll(platforms);

  expect(findJob(db, jobId)).toMatchObject({ state: "succeeded", errorCode: null });
  expect(asr).toEqual([LENT_ASR]);
  expect(findTranscript(db, videoId)?.engine).toBe("siliconflow/boss-asr_primary");
  expect(used()).toBe(AUDIO_SECONDS);
  // Notes run on the lent LLM too, and are not counted.
  expect(llm).toEqual([LENT_LLM]);
  expect(findNotes(db, videoId)?.model).toBe("boss-llm");
  expect(used()).toBe(AUDIO_SECONDS);
  expect(sponsoredUsageIn(db, "2026-10")).toEqual([
    { id: "friend", name: "朋友", email: "friend@example.test", seconds: AUDIO_SECONDS },
  ]);
});

test("a slot the friend filled runs on their own key and is not counted", async () => {
  lend();
  giveKey("friend", "asr_primary", OWN_ASR);
  const { jobId } = queue();
  const { platforms, asr, llm } = recording();
  await runAll(platforms);

  expect(findJob(db, jobId)?.state).toBe("succeeded");
  expect(asr).toEqual([OWN_ASR]);
  expect(used()).toBe(0);
  // The LLM slot they left empty is still lent.
  expect(llm).toEqual([LENT_LLM]);
});

test("audio that would go past the month's allowance fails before recognition and costs nothing; landing on it passes", async () => {
  lend();
  addSponsoredSeconds(db, "friend", "2026-10", ALLOWANCE_SECONDS - AUDIO_SECONDS + 1, OCTOBER);
  const over = queue();
  const first = recording();
  await runAll(first.platforms);

  expect(findJob(db, over.jobId)).toMatchObject({
    state: "failed",
    errorCode: "sponsor_quota_exceeded",
    errorDetail: "每月 10 分钟，本月已用 9.7 分钟，这个视频 0.4 分钟，超出了。",
  });
  expect(first.asr).toEqual([]);
  expect(findTranscript(db, over.videoId)).toBeUndefined();
  expect(used()).toBe(ALLOWANCE_SECONDS - AUDIO_SECONDS + 1);

  // One second less used: the same audio lands exactly on the allowance.
  db.$client.run("UPDATE sponsored_usage SET seconds = seconds - 1");
  const exact = queue();
  const second = recording();
  await runAll(second.platforms);
  expect(findJob(db, exact.jobId)?.state).toBe("succeeded");
  expect(second.asr).toEqual([LENT_ASR]);
  expect(used()).toBe(ALLOWANCE_SECONDS);
});

test("a new month starts from zero", async () => {
  lend();
  addSponsoredSeconds(db, "friend", "2026-10", ALLOWANCE_SECONDS, OCTOBER);
  const october = queue();
  await runAll(fakePlatforms(), OCTOBER);
  expect(findJob(db, october.jobId)?.errorCode).toBe("sponsor_quota_exceeded");

  const november = queue("friend", NOVEMBER);
  await runAll(fakePlatforms(), NOVEMBER);
  expect(findJob(db, november.jobId)?.state).toBe("succeeded");
  expect(used("friend", "2026-11")).toBe(AUDIO_SECONDS);
  expect(used("friend", "2026-10")).toBe(ALLOWANCE_SECONDS);
});

test("a video whose platform subtitles make recognition unnecessary costs nothing, even with the allowance used up", async () => {
  lend();
  addSponsoredSeconds(db, "friend", "2026-10", ALLOWANCE_SECONDS, OCTOBER);
  const { videoId, jobId } = queue();
  const base = fakePlatforms();
  const { platforms, asr } = recording({
    fetchMedia: async (...args) => ({
      ...(await base.fetchMedia(...args)),
      subtitles: [{ startMs: 0, endMs: 2_000, text: "平台自带的字幕" }],
    }),
  });
  await runAll(platforms);

  expect(findJob(db, jobId)?.state).toBe("succeeded");
  expect(findTranscript(db, videoId)?.origin).toBe("platform_subtitles");
  expect(asr).toEqual([]);
  expect(used()).toBe(ALLOWANCE_SECONDS);
});

test("a failed recognition costs nothing; trying again and transcribing again each count like any job", async () => {
  lend(["asr_primary"]);
  const { videoId, jobId } = queue();
  await runAll(
    fakePlatforms({
      async transcribe() {
        throw new JobFailure("asr_failed", "服务商出错了");
      },
    }),
  );
  expect(findJob(db, jobId)).toMatchObject({ state: "failed", errorCode: "asr_failed" });
  expect(used()).toBe(0);

  // Recognised, but with nothing in it: the job fails all the same, and nothing is counted.
  const empty = queue();
  await runAll(
    fakePlatforms({
      transcribe: async () => ({ segments: [], language: null, engine: "x/y" }),
    }),
  );
  expect(findJob(db, empty.jobId)).toMatchObject({ state: "failed", errorCode: "asr_failed" });
  expect(used()).toBe(0);

  const again = () => enqueueJob(db, { videoId, userId: "friend", kind: "transcribe" }, OCTOBER);
  const retried = again();
  await runAll(fakePlatforms());
  expect(findJob(db, retried)?.state).toBe("succeeded");
  expect(used()).toBe(AUDIO_SECONDS);

  // The same video once more, now that it has a transcript.
  const second = again();
  await runAll(fakePlatforms());
  expect(findJob(db, second)?.state).toBe("succeeded");
  expect(findTranscript(db, videoId)?.revision).toBe(2);
  expect(used()).toBe(2 * AUDIO_SECONDS);
});

test("only the slots the sponsor filled are lent", async () => {
  // Speech recognition but no LLM: the friend is transcribed, and no notes are asked for.
  lend(["asr_primary"]);
  const transcribed = queue();
  const first = recording();
  await runAll(first.platforms);
  expect(findJob(db, transcribed.jobId)?.state).toBe("succeeded");
  expect(first.llm).toEqual([]);
  expect(latestJobs(db, [transcribed.videoId], "notes").get(transcribed.videoId)).toBeUndefined();

  // The sponsor's speech recognition is gone: there is nothing to transcribe on.
  db.delete(providerSettings).run();
  giveKey("boss", "llm", LENT_LLM);
  const stuck = queue();
  const second = recording();
  await runAll(second.platforms);
  expect(findJob(db, stuck.jobId)).toMatchObject({
    state: "failed",
    errorCode: "asr_not_configured",
  });
  expect(second.asr).toEqual([]);
});

test("with lending off, or the sponsor no longer an enabled admin, a friend without keys is not transcribed", async () => {
  giveKey("boss", "asr_primary", LENT_ASR);
  giveKey("boss", "llm", LENT_LLM);
  const refused = async () => {
    const { jobId } = queue();
    const { platforms, asr } = recording();
    await runAll(platforms);
    return { ...findJob(db, jobId), asr };
  };
  const notConfigured = { state: "failed", errorCode: "asr_not_configured", asr: [] };

  // Never switched on.
  expect(await refused()).toMatchObject(notConfigured);

  // Switched on, then off again.
  setSponsorship(db, { sponsorId: "boss", monthlyMinutes: 10 }, OCTOBER);
  setSponsorship(db, { sponsorId: null, monthlyMinutes: 10 }, OCTOBER);
  expect(await refused()).toMatchObject(notConfigured);

  // On, but the sponsor was made an ordinary member, then disabled: they could not switch it off.
  setSponsorship(db, { sponsorId: "boss", monthlyMinutes: 10 }, OCTOBER);
  updateUserRow(db, "boss", { role: "user" });
  expect(await refused()).toMatchObject(notConfigured);
  updateUserRow(db, "boss", { role: "admin", banned: true });
  expect(await refused()).toMatchObject(notConfigured);
  expect(sponsoredUsageIn(db, "2026-10")).toEqual([]);
});

test("the sponsor's own videos are never counted", async () => {
  lend();
  const { jobId } = queue("boss");
  const { platforms, asr } = recording();
  await runAll(platforms);

  expect(findJob(db, jobId)?.state).toBe("succeeded");
  expect(asr).toEqual([LENT_ASR]);
  expect(sponsoredUsageIn(db, "2026-10")).toEqual([]);

  // Nor is the sponsor held to the allowance.
  addSponsoredSeconds(db, "boss", "2026-10", ALLOWANCE_SECONDS, OCTOBER);
  const more = queue("boss");
  await runAll(fakePlatforms());
  expect(findJob(db, more.jobId)?.state).toBe("succeeded");
  expect(used("boss")).toBe(ALLOWANCE_SECONDS);
});

test("a lent key never reaches a job's failure or the database, and the failure says whose key it was", async () => {
  lend();
  const { jobId } = queue();
  await runAll(
    fakePlatforms({
      async transcribe(_audio, credentials) {
        throw new JobFailure("asr_auth_failed", `rejected ${credentials.apiKey}`);
      },
    }),
  );
  const asrFailure = findJob(db, jobId);
  expect(asrFailure).toMatchObject({ state: "failed", errorCode: "asr_auth_failed" });
  expect(asrFailure?.errorDetail).toBe("用的是站长提供的 Key，请告诉站长。rejected ***");
  expect(used()).toBe(0);

  const { videoId } = queue();
  await runAll(
    fakePlatforms({
      async writeNotes(_input, credentials) {
        throw new JobFailure("llm_quota_exceeded", `no balance for ${credentials.apiKey}`);
      },
    }),
  );
  const notesFailure = latestJobs(db, [videoId], "notes").get(videoId);
  expect(notesFailure).toMatchObject({ state: "failed", errorCode: "llm_quota_exceeded" });
  expect(notesFailure?.errorDetail).toBe("用的是站长提供的 Key，请告诉站长。no balance for ***");

  // A failure on the friend's own key is theirs to fix and is left as the provider put it.
  giveKey("friend", "asr_primary", OWN_ASR);
  const own = queue();
  await runAll(
    fakePlatforms({
      async transcribe() {
        throw new JobFailure("asr_auth_failed", "HTTP 401");
      },
    }),
  );
  expect(findJob(db, own.jobId)?.errorDetail).toBe("HTTP 401");

  const dump = Buffer.from(db.$client.serialize()).toString("latin1");
  expect(dump).not.toContain("sk-LENT");
});

test("primary and backup each run on the friend's own key or a lent one; what is counted follows the key that did the work", async () => {
  // Both lent, the primary fails: the backup's work is counted once.
  lend(["asr_primary", "asr_backup"]);
  const failing = (keys: string[]): Partial<Platforms> => ({
    async transcribe(_audio, credentials) {
      if (keys.includes(credentials.apiKey)) throw new JobFailure("asr_failed", "这把 Key 不行");
      return { segments: [{ startMs: 0, endMs: 1_000, text: "好" }], language: "zh", engine: "e" };
    },
  });
  const both = queue();
  const first = recording(failing([LENT_ASR]));
  await runAll(first.platforms);
  expect(findJob(db, both.jobId)?.state).toBe("succeeded");
  expect(first.asr).toEqual([LENT_ASR, LENT_BACKUP]);
  expect(used()).toBe(AUDIO_SECONDS);

  // The friend's own primary fails and the lent backup does the work: counted.
  giveKey("friend", "asr_primary", OWN_ASR);
  const fallback = queue();
  const second = recording(failing([OWN_ASR]));
  await runAll(second.platforms);
  expect(findJob(db, fallback.jobId)?.state).toBe("succeeded");
  expect(second.asr).toEqual([OWN_ASR, LENT_BACKUP]);
  expect(used()).toBe(2 * AUDIO_SECONDS);

  // The allowance is used up: the lent backup is not tried, and the failure is their own key's.
  db.$client.run(`UPDATE sponsored_usage SET seconds = ${ALLOWANCE_SECONDS}`);
  const blocked = queue();
  const third = recording(failing([OWN_ASR]));
  await runAll(third.platforms);
  expect(findJob(db, blocked.jobId)).toMatchObject({ state: "failed", errorCode: "asr_failed" });
  expect(third.asr).toEqual([OWN_ASR]);

  // Lent primary, own backup, allowance used up: their own key still gets them a transcript.
  db.delete(providerSettings).run();
  giveKey("boss", "asr_primary", LENT_ASR);
  giveKey("friend", "asr_backup", OWN_ASR);
  const ownBackup = queue();
  const fourth = recording();
  await runAll(fourth.platforms);
  expect(findJob(db, ownBackup.jobId)?.state).toBe("succeeded");
  expect(fourth.asr).toEqual([OWN_ASR]);
  expect(used()).toBe(ALLOWANCE_SECONDS);
});

test("videos transcribed side by side cannot each fit into the same remaining minutes; a job that ended holds nothing", async () => {
  lend(["asr_primary", "asr_backup"]);
  const base = fakePlatforms();
  let refusing: string[] = [];
  const worker = createWorker({
    db,
    platforms: {
      ...base,
      async transcribe(audio, credentials, signal, onProgress) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (refusing.includes(credentials.apiKey)) throw new JobFailure("asr_failed", "不行");
        return base.transcribe(audio, credentials, signal, onProgress);
      },
    },
    paths,
    box,
    settings,
    now: () => OCTOBER,
    log: () => {},
  });
  const run = async () => {
    while (worker.tick() > 0) await worker.idle();
  };
  /** Leaves exactly `seconds` of this month's allowance. */
  const leave = (seconds: number) => {
    db.delete(sponsoredUsage).run();
    addSponsoredSeconds(db, "friend", "2026-10", ALLOWANCE_SECONDS - seconds, OCTOBER);
  };

  // Room for one 21-second video, not for two.
  leave(30);
  const jobs = [queue(), queue()];
  await run();
  const outcomes = jobs.map(({ jobId }) => findJob(db, jobId));
  expect(outcomes.map((job) => job?.state).sort()).toEqual(["failed", "succeeded"]);
  const failed = outcomes.find((job) => job?.state === "failed");
  expect(failed?.errorCode).toBe("sponsor_quota_exceeded");
  expect(failed?.errorDetail).toBe(
    "每月 10 分钟，本月已用 9.5 分钟，另有 0.4 分钟正在转录，这个视频 0.4 分钟，超出了。",
  );
  expect(used()).toBe(ALLOWANCE_SECONDS - 30 + AUDIO_SECONDS);

  // From here on each video fits exactly, so anything still held by an earlier job would show.
  const fits = async () => {
    leave(AUDIO_SECONDS);
    const { jobId } = queue();
    await run();
    return { state: findJob(db, jobId)?.state, used: used() };
  };
  const done = { state: "succeeded" as const, used: ALLOWANCE_SECONDS };
  // After the one that finished and the one that was refused.
  expect(await fits()).toEqual(done);
  // After one whose recognition failed on both lent keys (and cost nothing).
  refusing = [LENT_ASR, LENT_BACKUP];
  expect(await fits()).toEqual({ state: "failed", used: ALLOWANCE_SECONDS - AUDIO_SECONDS });
  // After one that went from the lent primary to the lent backup (counted once).
  refusing = [LENT_ASR];
  expect(await fits()).toEqual(done);
  refusing = [];
  expect(await fits()).toEqual(done);
});
