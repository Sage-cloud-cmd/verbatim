import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderKind, ProviderSlot, SegmentInput } from "@verbatim/contract";
import {
  type AudioSpan,
  JobFailure,
  type Platforms,
  type Recognized,
  type SpeakersLater,
  type Unfinished,
  UnfinishedRecognition,
} from "@verbatim/core";
import {
  allSegments,
  coverFile,
  type DataPaths,
  type Db,
  dataPaths,
  enqueueJob,
  findJob,
  findMediaFile,
  findNotes,
  findTranscript,
  keyContext,
  latestJobs,
  notes,
  openDatabase,
  providerSettings,
  readTextSoFar,
  SecretBox,
  saveMediaFile,
  saveTranscript,
  series,
  transcriptGaps,
  user,
  videoById,
  videos,
} from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { createPlatforms } from "@verbatim/platforms";
import type { WorkerSettings } from "../config";
import { createWorker } from "../runner";

// Recognition that stops short, as the worker sees it: the backup takes over only what is left,
// and with no backup what came back is settled. Temporary directories and an in-memory database
// only; no provider is ever contacted.

let dir: string;
let db: Db;
let paths: DataPaths;
const box = new SecretBox(randomBytes(32));

const settings: WorkerSettings = {
  workerId: "test-worker",
  concurrency: 1,
  notesConcurrency: 1,
  jobTimeoutMs: 60_000,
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
  dir = mkdtempSync(join(tmpdir(), "verbatim-recognition-"));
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
  speakers = false,
) {
  db.insert(providerSettings)
    .values({
      userId: "u",
      slot,
      provider,
      baseUrl: null,
      model: `${slot}-model`,
      apiKeyCipher: box.seal(apiKey, keyContext("u", slot)),
      keyHint: "",
      speakers,
      updatedAt: new Date(),
    })
    .run();
}

function queueVideo(platform: "bilibili" | "upload" = "bilibili") {
  const at = new Date();
  db.insert(videos)
    .values({
      id: "v",
      userId: "u",
      platform,
      sourceUrl: platform === "upload" ? null : "https://www.bilibili.com/video/BV1ab411c7de",
      sourceKey: platform === "upload" ? null : "bilibili:v",
      title: "v",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  return enqueueJob(db, { videoId: "v", userId: "u", kind: "transcribe" }, Date.now());
}

function startWorker(platforms: Platforms) {
  const lines: string[] = [];
  const worker = createWorker({
    db,
    platforms,
    paths,
    box,
    settings,
    log: (line) => lines.push(line),
  });
  worker.tick();
  return { worker, lines };
}

async function until(done: () => boolean, what: string, limit = 5_000) {
  for (let waited = 0; !done(); waited++) {
    if (waited > limit) throw new Error(`timed out waiting until ${what}`);
    await Bun.sleep(1);
  }
}

function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { wait: () => promise, open: () => resolve() };
}

/** What the owner can read of video `v` while it is recognised. */
const readable = () => readTextSoFar(db, "u", "v", 0, 10_000).segments.map((s) => s.text);

const A = { startMs: 1_000, endMs: 4_000, text: "第一句。" };
const B = { startMs: 130_000, endMs: 140_000, text: "备用认出的一句。" };
const C = { startMs: 250_000, endMs: 255_000, text: "最后一句。" };
const LEFT: AudioSpan = { startMs: 120_000, endMs: 240_000 };
const BOTH = "dashscope/asr_primary-model + siliconflow/asr_backup-model";

/** An `Unfinished` under the test's control: what `settle` does, and what was asked of it. */
function leftover(
  settle: () => Recognized = () => ({ segments: [A, C], language: null, engine: "x" }),
) {
  const asked = { settled: 0, cancelled: 0 };
  const unfinished: Unfinished = {
    left: [LEFT],
    settle: () => {
      asked.settled++;
      return settle();
    },
    cancel: () => {
      asked.cancelled++;
    },
  };
  return { unfinished, asked };
}

describe("a primary that stops short", () => {
  test("the backup is handed what the primary left, the text so far never empties, and the transcript says which part the backup did", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    const jobId = queueVideo();
    const { unfinished, asked } = leftover();
    const handed: (Unfinished | undefined)[] = [];
    const primaryDone = gate();
    const backupGoes = gate();
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      async transcribe(_audio, credentials, _signal, _onProgress, onPartial, options) {
        if (credentials.apiKey === "primary-key") {
          onPartial?.([A]);
          await primaryDone.wait();
          throw new UnfinishedRecognition("asr_failed", "百炼响应超时", unfinished);
        }
        handed.push(options?.unfinished);
        await backupGoes.wait();
        onPartial?.([A, B]);
        await Bun.sleep(settings.soFarEveryMs * 3);
        return {
          segments: [A, B, C],
          language: null,
          engine: BOTH,
          tookOver: { spans: [{ startMs: 125_000, endMs: 240_000 }], all: false },
        };
      },
    };
    const { worker } = startWorker(platforms);
    await until(() => readable().length === 1, "the primary's text can be read");
    const position = readTextSoFar(db, "u", "v", 0, 10_000).next;
    primaryDone.open();
    await until(() => handed.length === 1, "the backup is started");
    // The very thing the primary left, and what was read stays readable meanwhile.
    expect(handed[0]).toBe(unfinished);
    await Bun.sleep(settings.soFarEveryMs * 4);
    expect(readable()).toEqual([A.text]);
    backupGoes.open();
    await until(() => readable().length === 2, "the backup's text is added");
    // Added to, not started over: a reader goes on from where they were.
    expect(readTextSoFar(db, "u", "v", position, 10_000)).toMatchObject({
      fromStart: false,
      segments: [{ index: 1, ...B }],
    });
    await worker.idle();
    expect(findJob(db, jobId)?.state).toBe("succeeded");
    expect(findTranscript(db, "v")).toMatchObject({
      engine: BOTH,
      backupBecause: "02:05–04:00（百炼响应超时）",
      gaps: null,
    });
    expect(allSegments(db, "v").map((s) => s.text)).toEqual([A.text, B.text, C.text]);
    expect(asked).toEqual({ settled: 0, cancelled: 0 });
  });

  test("a recognizer is told it may hand over only when a later slot is set up", async () => {
    const told: (boolean | undefined)[] = [];
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      async transcribe(audio, credentials, signal, onProgress, _onPartial, options) {
        told.push(options?.handOver);
        if (credentials.apiKey === "primary-key")
          throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
        return base.transcribe(audio, credentials, signal, onProgress);
      },
    };
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    queueVideo();
    await startWorker(platforms).worker.idle();
    expect(told).toEqual([true, false]);
  });

  test("a backup that did everything is said to have, as before", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    queueVideo();
    const { unfinished } = leftover();
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      async transcribe(audio, credentials, signal, onProgress, _onPartial, options) {
        if (credentials.apiKey === "primary-key") {
          throw new UnfinishedRecognition("asr_quota_exceeded", "百炼账户欠费", unfinished);
        }
        expect(options?.unfinished).toBe(unfinished);
        const speech = await base.transcribe(audio, credentials, signal, onProgress);
        return { ...speech, tookOver: { spans: [LEFT], all: true } };
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findTranscript(db, "v")).toMatchObject({
      engine: "siliconflow/asr_backup-model",
      backupBecause: "百炼账户欠费",
    });
  });

  test("where the backup was asked and came back without text too, the transcript says it was used there", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    queueVideo();
    const { unfinished } = leftover();
    const platforms: Platforms = {
      ...fakePlatforms(),
      async transcribe(_audio, credentials) {
        if (credentials.apiKey === "primary-key") {
          throw new UnfinishedRecognition(
            "asr_failed",
            "百炼返回 HTTP 400（InvalidParameter）",
            unfinished,
          );
        }
        return {
          segments: [A, C],
          language: null,
          engine: BOTH,
          gaps: [LEFT],
          tookOver: { spans: [], all: false, emptied: [LEFT] },
        };
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    const stored = findTranscript(db, "v");
    expect(stored).toMatchObject({
      engine: BOTH,
      backupBecause: "百炼返回 HTTP 400（InvalidParameter）；02:00–04:00 兜底那家也没听出文字",
    });
    expect(stored && transcriptGaps(stored)).toEqual([LEFT]);
  });

  test("a backup that filled part of what was left and was refused for the rest says both", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    queueVideo();
    const { unfinished } = leftover();
    const rest = { startMs: 180_000, endMs: 240_000 };
    const after = leftover(() => ({
      segments: [A, B, C],
      language: null,
      engine: BOTH,
      gaps: [rest],
      tookOver: { spans: [{ startMs: 120_000, endMs: 180_000 }], all: false },
    }));
    const platforms: Platforms = {
      ...fakePlatforms(),
      async transcribe(_audio, credentials) {
        if (credentials.apiKey === "primary-key") {
          throw new UnfinishedRecognition("asr_failed", "百炼响应超时", unfinished);
        }
        throw new UnfinishedRecognition("asr_quota_exceeded", "硅基流动余额不足", after.unfinished);
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findTranscript(db, "v")?.backupBecause).toBe(
      "02:00–03:00（百炼响应超时）；03:00–04:00 兜底那家没补上：硅基流动余额不足",
    );
  });

  test("with no backup, what came back is settled into the transcript and its gaps are kept; no backup is named", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    const jobId = queueVideo();
    const { unfinished, asked } = leftover(() => ({
      segments: [A, C],
      language: null,
      engine: "dashscope/asr_primary-model",
      gaps: [LEFT],
    }));
    const platforms: Platforms = {
      ...fakePlatforms(),
      async transcribe() {
        throw new UnfinishedRecognition("asr_failed", "百炼响应超时", unfinished);
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findJob(db, jobId)?.state).toBe("succeeded");
    const stored = findTranscript(db, "v");
    expect(stored).toMatchObject({ engine: "dashscope/asr_primary-model", backupBecause: null });
    expect(stored && transcriptGaps(stored)).toEqual([LEFT]);
    expect(allSegments(db, "v").map((s) => s.text)).toEqual([A.text, C.text]);
    expect(asked).toEqual({ settled: 1, cancelled: 0 });
  });

  test("what settling refuses fails the job, with every slot's reason", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    const jobId = queueVideo();
    const refused = new JobFailure("asr_quota_exceeded", "硅基流动余额不足");
    const { unfinished } = leftover(() => {
      throw refused;
    });
    const platforms: Platforms = {
      ...fakePlatforms(),
      async transcribe(_audio, credentials, _signal, _onProgress, _onPartial, options) {
        if (credentials.apiKey === "primary-key") {
          throw new UnfinishedRecognition("asr_quota_exceeded", "百炼账户欠费", unfinished);
        }
        throw new UnfinishedRecognition(
          refused.code,
          refused.detail,
          options?.unfinished ?? unfinished,
        );
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findJob(db, jobId)).toMatchObject({
      state: "failed",
      errorCode: "asr_quota_exceeded",
      errorDetail: "百炼账户欠费；硅基流动余额不足",
    });
    expect(findTranscript(db, "v")).toBeUndefined();
  });

  test("a key in a stopped-short failure never reaches the database, and what was left is still handed on", async () => {
    configure("asr_primary", "sk-LEAKY-0123456789", "dashscope");
    configure("asr_backup", "backup-key");
    queueVideo();
    const { unfinished } = leftover();
    let handed: Unfinished | undefined;
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      async transcribe(audio, credentials, signal, onProgress, _onPartial, options) {
        if (credentials.apiKey.includes("LEAKY")) {
          throw new UnfinishedRecognition("asr_failed", `超时 ${credentials.apiKey}`, unfinished);
        }
        handed = options?.unfinished;
        const speech = await base.transcribe(audio, credentials, signal, onProgress);
        return { ...speech, tookOver: { spans: [LEFT], all: false } };
      },
    };
    const { worker, lines } = startWorker(platforms);
    await worker.idle();
    expect(handed).toBe(unfinished);
    const stored = findTranscript(db, "v");
    expect(stored?.backupBecause).toBe("02:00–04:00（超时 ***）");
    expect(lines.join("\n")).not.toContain("LEAKY");
  });
});

describe("transcribing again", () => {
  const earlier = [0, 1, 2, 3].map((i) => ({
    startMs: i * 2_500,
    endMs: i * 2_500 + 2_000,
    text: `原来的第 ${i + 1} 句。`,
  }));
  /** A recognizer whose transcript has only two sentences, after 10 s, and nothing before. */
  const withGap = (gaps: AudioSpan[]): Platforms => ({
    ...fakePlatforms(),
    async transcribe() {
      return {
        segments: [
          { startMs: 10_000, endMs: 12_000, text: "新的一句。" },
          { startMs: 12_000, endMs: 14_000, text: "新的又一句。" },
        ],
        language: null,
        engine: "dashscope/asr_primary-model",
        gaps,
      };
    },
  });

  test("an attempt missing stretches where the transcript there has text fails, and that transcript stays as it was, notes and all", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("llm", "llm-key");
    const jobId = queueVideo();
    saveTranscript(db, "v", { origin: "asr", engine: "x", language: null, segments: earlier });
    const { worker } = startWorker(withGap([{ startMs: 0, endMs: 9_000 }]));
    await worker.idle();
    expect(findJob(db, jobId)).toMatchObject({
      state: "failed",
      errorCode: "asr_failed",
      errorDetail: "重新转录有 1 段没有识别出来（00:00–00:09），原来的转录保留不变",
    });
    expect(findTranscript(db, "v")).toMatchObject({ revision: 1, gaps: null, segmentCount: 4 });
    expect(allSegments(db, "v").map((s) => s.text)).toEqual(earlier.map((s) => s.text));
    expect(latestJobs(db, ["v"], "notes").get("v")).toBeUndefined();
  });

  test("where the transcript there had no text either, the new one with its gaps takes its place", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    const jobId = queueVideo();
    saveTranscript(db, "v", { origin: "asr", engine: "x", language: null, segments: earlier });
    const { worker } = startWorker(withGap([{ startMs: 20_000, endMs: 30_000 }]));
    await worker.idle();
    expect(findJob(db, jobId)?.state).toBe("succeeded");
    const stored = findTranscript(db, "v");
    expect(stored?.revision).toBe(2);
    expect(stored && transcriptGaps(stored)).toEqual([{ startMs: 20_000, endMs: 30_000 }]);
  });
});

describe("speakers that do not come", () => {
  /**
   * Speakers to follow the text: `settle` hands them over (or none, with why), and calling them off
   * resolves them with nothing and no reason, as the real ones do.
   */
  function later() {
    const { promise, resolve } = Promise.withResolvers<SegmentInput[] | null>();
    let missing: string | null = null;
    const speakers = {
      ready: promise,
      cancel: () => resolve(null),
      missing: () => missing,
    };
    const settle = (segments: SegmentInput[] | null, why: string | null = null) => {
      missing = why;
      resolve(segments);
    };
    return { speakers, settle };
  }
  const speaking = (speakers: SpeakersLater): Platforms => {
    const base = fakePlatforms();
    return {
      ...base,
      async transcribe(audio, credentials, signal, onProgress) {
        return { ...(await base.transcribe(audio, credentials, signal, onProgress)), speakers };
      },
    };
  };

  test("why they did not come is kept with the transcript, and speakers that do come clear it", async () => {
    configure("asr_primary", "primary-key", "dashscope", true);
    queueVideo();
    const first = later();
    const { worker } = startWorker(speaking(first.speakers));
    await until(() => findTranscript(db, "v") !== undefined, "the text is stored");
    expect(findTranscript(db, "v")?.speakersMissing).toBeNull();
    first.settle(null, "只听出一个人的声音");
    await worker.idle();
    expect(findTranscript(db, "v")).toMatchObject({
      speakersMissing: "只听出一个人的声音",
      speakersPendingAt: null,
    });

    // Transcribed again, the speakers come this time.
    enqueueJob(db, { videoId: "v", userId: "u", kind: "transcribe" }, Date.now());
    const second = later();
    const again = startWorker(speaking(second.speakers)).worker;
    await until(() => findTranscript(db, "v")?.revision === 2, "the new text is stored");
    const told = allSegments(db, "v").map((s, i) => ({ ...s, speaker: i % 2 }));
    second.settle(
      told.map(({ startMs, endMs, text, speaker }) => ({ startMs, endMs, text, speaker })),
    );
    await again.idle();
    expect(findTranscript(db, "v")).toMatchObject({ revision: 3, speakersMissing: null });
  });

  test("a wait called off because the worker stops says that a restart interrupted it", async () => {
    configure("asr_primary", "primary-key", "dashscope", true);
    queueVideo();
    const { speakers } = later();
    const { worker } = startWorker(speaking(speakers));
    await until(() => findTranscript(db, "v") !== undefined, "the text is stored");
    await worker.stop();
    expect(findTranscript(db, "v")).toMatchObject({
      speakersMissing: "说话人分离被服务重启打断了，「重新转录」可以补上",
      speakersPendingAt: null,
    });
  });

  test("a reason that comes with the text is stored with it", async () => {
    configure("asr_primary", "primary-key", "dashscope", true);
    queueVideo();
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      async transcribe(audio, credentials, signal, onProgress) {
        const speech = await base.transcribe(audio, credentials, signal, onProgress);
        return { ...speech, speakersMissing: "音频超过 2 小时，说话人分离只做 2 小时以内的音频" };
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findTranscript(db, "v")).toMatchObject({
      speakersMissing: "音频超过 2 小时，说话人分离只做 2 小时以内的音频",
      speakersPendingAt: null,
    });
  });

  test("voices the primary was to tell apart, which a backup that started over did not: says so", async () => {
    configure("asr_primary", "primary-key", "dashscope", true);
    configure("asr_backup", "backup-key");
    queueVideo();
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      async transcribe(audio, credentials, signal, onProgress) {
        if (credentials.apiKey === "primary-key") {
          throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
        }
        return base.transcribe(audio, credentials, signal, onProgress);
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findTranscript(db, "v")).toMatchObject({
      engine: "siliconflow/asr_backup-model",
      speakersMissing: "这次全部由兜底那家转写，没有区分说话人",
    });
  });

  test("nobody asked for voices: nothing is said to be missing", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    queueVideo();
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      async transcribe(audio, credentials, signal, onProgress) {
        if (credentials.apiKey === "primary-key") {
          throw new JobFailure("asr_failed", "百炼返回 HTTP 503");
        }
        return base.transcribe(audio, credentials, signal, onProgress);
      },
    };
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findTranscript(db, "v")?.speakersMissing).toBeNull();
  });
});

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");

describe.skipIf(!ffmpeg || !ffprobe)("through the real recognizers, scripted", () => {
  const DS = "https://dashscope.aliyuncs.com";
  const OSS = "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com";
  const GENERATION = `${DS}/api/v1/services/aigc/multimodal-generation/generation`;
  const SILICONFLOW = "https://api.siliconflow.cn/v1/audio/transcriptions";

  /** How many bytes of MP3 a recognition request carries inline, or null for an `oss://` one. */
  const inlineBytes = (body: unknown): number | null => {
    const found = /"data":"data:audio\/mpeg;base64,([^"]*)"/.exec(String(body));
    return found ? Buffer.from(found[1] ?? "", "base64").length : null;
  };

  /** An upload of four tones (40, 45, 50 and 55 s) with a pause after each: a chunk each. */
  function upload() {
    const inputs = [40, 45, 50, 55].flatMap((d, i) => [
      `sine=f=${440 + i * 110}:d=${d}[t${i}]`,
      `anullsrc=r=44100:cl=mono:d=1[p${i}]`,
    ]);
    const graph = `${inputs.join(";")};[t0][p0][t1][p1][t2][p2][t3][p3]concat=n=8:v=0:a=1[out]`;
    const target = join(paths.sources, "v");
    mkdirSync(target, { recursive: true });
    const made = Bun.spawnSync([
      ffmpeg ?? "ffmpeg",
      ...["-v", "error", "-filter_complex", graph, "-map", "[out]", join(target, "talk.wav")],
    ]);
    expect(made.exitCode).toBe(0);
  }

  test("百炼 fails one chunk: 硅基流动 does that chunk alone, nothing that came back is asked again, the text so far never empties, and the transcript names both", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    configure("asr_backup", "backup-key");
    upload();
    const jobId = queueVideo("upload");
    // 百炼 tells its chunks apart by size (64 kbps: 8 bytes a millisecond): 40 / 46 / 51 / 56 s.
    const chunkOf = (bytes: number) =>
      [43_000, 48_500, 53_500].filter((ms) => bytes > ms * 8).length;
    const uploaded = new Map<string, number>();
    const asked: number[] = [];
    const sent: number[] = [];
    const backupGoes = gate();
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${DS}/api/v1/uploads?`)) {
        return Response.json({
          data: {
            policy: "p",
            signature: "s",
            upload_dir: "dashscope-instant/abc",
            upload_host: OSS,
            oss_access_key_id: "id",
            x_oss_object_acl: "private",
            x_oss_forbid_overwrite: "true",
          },
        });
      }
      if (url.startsWith(OSS)) {
        const form = init?.body as FormData;
        const file = form.get("file") as File;
        uploaded.set(String(form.get("key")), chunkOf(file.size));
        return new Response("");
      }
      if (url === GENERATION) {
        const bytes = inlineBytes(init?.body);
        const index =
          bytes === null
            ? (uploaded.get(/oss:\/\/([^"]+)/.exec(String(init?.body))?.[1] ?? "") ?? -1)
            : chunkOf(bytes);
        asked.push(index);
        if (index === 2) return Response.json({ code: "InvalidParameter" }, { status: 400 });
        const words = [{ begin_time: 0, end_time: 1_000, text: `甲${index}`, punctuation: "。" }];
        return Response.json({ output: { text: "…", sentence: { words } } });
      }
      if (url === SILICONFLOW) {
        await backupGoes.wait();
        const file = (init?.body as FormData | undefined)?.get("file") as File;
        sent.push((file.size - 44) / 32_000);
        return Response.json({ text: "备用。" });
      }
      return new Response("unexpected", { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    const platforms = createPlatforms({
      fetch,
      ffmpegPath: ffmpeg ?? "ffmpeg",
      ffprobePath: ffprobe ?? "ffprobe",
      asrConcurrency: 4,
    });
    const { worker, lines } = startWorker(platforms);
    // From the first sentence that can be read until the job is over, it never goes away.
    const seen: number[] = [];
    const watching = (async () => {
      while (findJob(db, jobId)?.state === "running") {
        seen.push(readable().length);
        await Bun.sleep(2);
      }
    })();
    await until(() => asked.length === 5 && readable().length > 0, "百炼 is done", 30_000);
    // 硅基流动 is held: what 百炼 recognised up to the failed chunk is what can be read.
    expect(readable()).toEqual(["甲0。"]);
    backupGoes.open();
    await worker.idle();
    await watching;
    expect(findJob(db, jobId)?.state).toBe("succeeded");
    const shown = seen.slice(seen.findIndex((n) => n > 0));
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((n) => n > 0)).toBe(true);
    // Each chunk went to 百炼 once, the refused one inline and then uploaded; 硅基流动 had only
    // the third one's 51 seconds, in pieces.
    expect(asked.toSorted()).toEqual([0, 1, 2, 2, 3]);
    expect(sent.reduce((sum, s) => sum + s, 0)).toBeGreaterThan(49);
    expect(sent.reduce((sum, s) => sum + s, 0)).toBeLessThan(53);
    const texts = allSegments(db, "v").map((s) => s.text);
    expect(texts).toEqual(["甲0。", "甲1。", ...sent.map(() => "备用。"), "甲3。"]);
    const stored = findTranscript(db, "v");
    expect(stored?.engine).toBe(BOTH);
    expect(stored?.backupBecause).toMatch(
      /^01:2\d–02:1\d（百炼返回 HTTP 400（InvalidParameter））$/,
    );
    expect(stored?.gaps).toBeNull();
    // The job's log says which job, which stretch and why; never what was said, a key or a link.
    expect(
      lines.some(
        (line) =>
          line.startsWith(`job ${jobId}: 百炼有 1 段没有识别出来（asr_failed）：`) &&
          /01:2\d–02:1\d/.test(line),
      ),
    ).toBe(true);
    for (const secret of ["甲", "备用。", "primary-key", "backup-key", "aliyuncs", "http"]) {
      expect(lines.join("\n")).not.toContain(secret);
    }
  }, 60_000);

  test("百炼 fails a chunk and there is no backup: more than a fifth missing fails the job with the true reason", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    upload();
    const jobId = queueVideo("upload");
    let n = 0;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`${DS}/api/v1/uploads?`)) {
        return Response.json({
          data: {
            policy: "p",
            signature: "s",
            upload_dir: "dashscope-instant/abc",
            upload_host: OSS,
            oss_access_key_id: "id",
            x_oss_object_acl: "private",
            x_oss_forbid_overwrite: "true",
          },
        });
      }
      if (url.startsWith(OSS)) return new Response("");
      if (url === GENERATION) {
        void init;
        // One in four fails, sent inline and then uploaded: the shortest share of this audio is
        // still more than a fifth.
        return n++ < 2
          ? Response.json({ code: "InvalidParameter" }, { status: 400 })
          : Response.json({
              output: {
                text: "…",
                sentence: {
                  words: [{ begin_time: 0, end_time: 900, text: "字", punctuation: "。" }],
                },
              },
            });
      }
      return new Response("unexpected", { status: 404 });
    }) as unknown as typeof globalThis.fetch;
    const platforms = createPlatforms({
      fetch,
      ffmpegPath: ffmpeg ?? "ffmpeg",
      ffprobePath: ffprobe ?? "ffprobe",
      asrConcurrency: 1,
    });
    const { worker } = startWorker(platforms);
    await worker.idle();
    // A quarter of the audio missing is too much to pass off as the transcript.
    expect(findJob(db, jobId)).toMatchObject({
      state: "failed",
      errorCode: "asr_failed",
      errorDetail: "百炼返回 HTTP 400（InvalidParameter）",
    });
    expect(findTranscript(db, "v")).toBeUndefined();
  }, 60_000);
});

test("a part the source says is one of a series goes into it as soon as it is fetched, even if recognition then fails", async () => {
  configure("asr_primary", "primary-key");
  const jobId = queueVideo();
  const base = fakePlatforms();
  const platforms: Platforms = {
    ...base,
    async fetchMedia(input, workDir, signal, onProgress) {
      const fetched = await base.fetchMedia(input, workDir, signal, onProgress);
      return {
        ...fetched,
        series: {
          key: "bilibili:bv1ab411c7de",
          title: "Codex 课",
          index: 2,
          total: 5,
          url: "https://www.bilibili.com/video/BV1ab411c7de",
        },
      };
    },
    async transcribe() {
      throw new JobFailure("asr_failed", "识别失败");
    },
  };
  const { worker } = startWorker(platforms);
  await worker.idle();
  expect(findJob(db, jobId)?.state).toBe("failed");
  const [row, ...others] = db.select().from(series).all();
  expect(others).toEqual([]);
  expect(row).toMatchObject({
    userId: "u",
    platform: "bilibili",
    sourceKey: "bilibili:bv1ab411c7de",
    title: "Codex 课",
    partsTotal: 5,
  });
  expect(db.select().from(videos).get()).toMatchObject({ seriesId: row?.id, seriesIndex: 2 });
});

describe("a public video someone else here has already transcribed", () => {
  const said: SegmentInput[] = [
    { startMs: 0, endMs: 1_000, text: "大家好。" },
    { startMs: 1_000, endMs: 2_000, text: "今天讲数据库。" },
  ];

  /** Alice's copy of the same video, transcribed, with notes, a cover and audio kept. */
  function aliceHasIt() {
    const at = new Date();
    db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.test" }).run();
    db.insert(videos)
      .values({
        id: "a",
        userId: "alice",
        platform: "bilibili",
        sourceUrl: "https://www.bilibili.com/video/BV1ab411c7de",
        sourceKey: "bilibili:v",
        title: "B 站的标题",
        durationMs: 2_000,
        coverAt: at,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const revision = saveTranscript(db, "a", {
      origin: "asr",
      engine: "dashscope/qwen-audio-3.1-asr-flash",
      language: "zh",
      backupBecause: "百炼欠费",
      segments: said,
    });
    db.insert(notes)
      .values({
        videoId: "a",
        markdown: "# 数据库入门",
        revision: 1,
        model: "qwen3.8-max",
        transcriptRevision: revision,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    mkdirSync(paths.covers, { recursive: true });
    writeFileSync(coverFile(paths, "a"), "cover");
    mkdirSync(join(paths.media, "a"), { recursive: true });
    writeFileSync(join(paths.media, "a", "audio.mp3"), "audio");
    saveMediaFile(db, {
      videoId: "a",
      path: join("a", "audio.mp3"),
      mime: "audio/mpeg",
      bytes: 5,
      expiresAt: new Date(at.getTime() + 86_400_000),
      createdAt: at,
    });
  }

  /** Platforms that count the fetches they are asked for. */
  function counting() {
    const fetched: string[] = [];
    const base = fakePlatforms();
    const platforms: Platforms = {
      ...base,
      fetchMedia: (input, ...rest) => {
        fetched.push(input.kind);
        return base.fetchMedia(input, ...rest);
      },
    };
    return { platforms, fetched };
  }

  test("it is copied, nothing fetched: the text, the notes, the cover and the audio; nothing that was hers alone", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    aliceHasIt();
    const jobId = queueVideo();
    const { platforms, fetched } = counting();
    const { worker, lines } = startWorker(platforms);
    await worker.idle();
    expect(findJob(db, jobId)?.state).toBe("succeeded");
    expect(fetched).toEqual([]);
    expect(
      allSegments(db, "v").map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    ).toEqual(said);
    expect(findTranscript(db, "v")).toMatchObject({ origin: "asr", backupBecause: null });
    expect(findNotes(db, "v")).toMatchObject({ markdown: "# 数据库入门", edited: false });
    expect(latestJobs(db, ["v"], "notes").get("v")).toBeUndefined();
    expect(videoById(db, "v")).toMatchObject({ title: "B 站的标题", durationMs: 2_000 });
    expect(readFileSync(coverFile(paths, "v"), "utf8")).toBe("cover");
    const audio = findMediaFile(db, "v");
    expect(audio?.path).toBe(join("v", "audio.mp3"));
    expect(readFileSync(join(paths.media, audio?.path ?? ""), "utf8")).toBe("audio");
    // Her files stay hers: deleting the copy leaves them.
    rmSync(join(paths.media, "v"), { recursive: true });
    expect(existsSync(join(paths.media, "a", "audio.mp3"))).toBe(true);
    expect(lines.some((line) => line.includes("copied from the library"))).toBe(true);
  });

  test("transcribing again is a recognition of its own, not a copy", async () => {
    configure("asr_primary", "primary-key", "dashscope");
    aliceHasIt();
    const jobId = queueVideo();
    saveTranscript(db, "v", { origin: "asr", engine: null, language: null, segments: said });
    const { platforms, fetched } = counting();
    const { worker } = startWorker(platforms);
    await worker.idle();
    expect(findJob(db, jobId)?.state).toBe("succeeded");
    expect(fetched).toHaveLength(1);
  });
});
