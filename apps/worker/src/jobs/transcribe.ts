import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { extname, join } from "node:path";
import type { JobErrorCode, SegmentInput, TranscriptOrigin } from "@verbatim/contract";
import {
  audioMime,
  type Credentials,
  type FetchedMedia,
  JobFailure,
  type MediaInput,
  meteredSeconds,
  noAudioReason,
  normalizeSegments,
  overAllowance,
  quotaExceededDetail,
  usageMonth,
} from "@verbatim/core";
import {
  addSponsoredSeconds,
  DAY_MS,
  type DataPaths,
  type Db,
  finishJob,
  mediaRetentionMs,
  recordTranscript,
  resolveCredentials,
  saveMediaFile,
  sponsoredSeconds,
  sponsorship,
  storedAudio,
  updateVideo,
  type VideoRow,
  videoById,
} from "@verbatim/db";
import { type JobContext, LeaseLost } from "../context";
import { saveCover } from "../covers";

/**
 * Where the worker reads a video's audio from: the platform itself (Bilibili, public links), else
 * the original file, else the audio kept after an earlier transcription.
 */
export function mediaInput(
  db: Db,
  video: VideoRow,
  paths: DataPaths,
  retentionMs: number | null,
  now: number,
): MediaInput {
  if (
    (video.platform === "bilibili" || video.platform === "web") &&
    video.sourceUrl &&
    video.sourceKey
  ) {
    return {
      kind: "source",
      source: {
        platform: video.platform,
        canonicalUrl: video.sourceUrl,
        sourceKey: video.sourceKey,
      },
    };
  }
  const audio = storedAudio(db, paths, video.id, retentionMs, now);
  if (!audio) throw new JobFailure("source_unavailable", noAudioReason(video.platform));
  return { kind: "file", ...audio };
}

/** What the unused `media_files.expires_at` gets while audio is kept for good: 100 years. */
const KEPT_FOR_GOOD_MS = 36_500 * DAY_MS;

/** Adapters must not echo keys, but if one does, the key never reaches the database. */
export function redactKey(error: unknown, credentials: Credentials): unknown {
  if (error instanceof JobFailure && error.detail?.includes(credentials.apiKey)) {
    return new JobFailure(error.code, error.detail.replaceAll(credentials.apiKey, "***"));
  }
  return error;
}

const KEY_PROBLEMS = new Set<JobErrorCode>([
  "asr_auth_failed",
  "asr_quota_exceeded",
  "llm_auth_failed",
  "llm_quota_exceeded",
]);

/**
 * A lent key that is refused or out of balance is the sponsor's to fix, and 「去设置」 would not
 * help the person: the detail says whose key it was.
 */
export function onLentKey(error: unknown): unknown {
  if (!(error instanceof JobFailure) || !KEY_PROBLEMS.has(error.code)) return error;
  return new JobFailure(error.code, `用的是站长提供的 Key，请告诉站长。${error.detail ?? ""}`);
}

/**
 * A job's hold on its owner's allowance of lent transcription (`Sponsorship` in the contract).
 * `take` runs before a lent key is used: null when the audio fits what is left of the month, and
 * it is then held; else the failure that says why not. Nothing is written here: the audio is
 * charged when the transcription succeeds, and the hold lasts until `release`, after that.
 */
function allowanceHold(ctx: JobContext) {
  const { db, job, lentInFlight } = ctx;
  let held: number | null = null;
  return {
    take(durationMs: number): JobFailure | null {
      if (held !== null) return null;
      const seconds = meteredSeconds(durationMs);
      const { monthlyMinutes } = sponsorship(db);
      const usedSeconds = sponsoredSeconds(db, job.userId, usageMonth(ctx.now()));
      const inFlightSeconds = lentInFlight.get(job.userId) ?? 0;
      if (overAllowance(monthlyMinutes, usedSeconds + inFlightSeconds, seconds)) {
        return new JobFailure(
          "sponsor_quota_exceeded",
          quotaExceededDetail({ monthlyMinutes, usedSeconds, inFlightSeconds, seconds }),
        );
      }
      lentInFlight.set(job.userId, inFlightSeconds + seconds);
      held = seconds;
      return null;
    },
    release(): void {
      if (held === null) return;
      const rest = (lentInFlight.get(job.userId) ?? 0) - held;
      if (rest > 0) lentInFlight.set(job.userId, rest);
      else lentInFlight.delete(job.userId);
      held = null;
    },
  };
}

type AllowanceHold = ReturnType<typeof allowanceHold>;

type Speech = { segments: SegmentInput[]; language: string | null; engine: string | null };

/**
 * `asr_primary`, then `asr_backup` if the primary fails (or is not set), each on the person's own
 * key or, for a slot they left empty, a lent one. A lent slot is passed over when the audio does
 * not fit what is left of the month's allowance. `sponsored`: a lent key produced the text.
 */
async function recognizeSpeech(
  ctx: JobContext,
  audio: { path: string; durationMs: number },
  hold: AllowanceHold,
): Promise<Speech & { sponsored: boolean }> {
  const { db, box, job } = ctx;
  const slots = (["asr_primary", "asr_backup"] as const)
    .map((slot) => resolveCredentials(db, box, job.userId, slot))
    .filter((found) => found !== null);
  if (slots.length === 0) {
    throw new JobFailure("asr_not_configured", "请先在设置里配置语音识别服务");
  }
  let lastError: unknown;
  let overQuota: JobFailure | null = null;
  for (const { credentials, sponsored } of slots) {
    if (sponsored) {
      overQuota = hold.take(audio.durationMs);
      if (overQuota) continue;
    }
    try {
      const speech = await ctx.platforms.transcribe(audio, credentials, ctx.signal, (p) =>
        ctx.progress("transcribing", p),
      );
      return { ...speech, sponsored };
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      const failure = redactKey(error, credentials);
      lastError = sponsored ? onLentKey(failure) : failure;
    }
  }
  // A key that was tried says more than an allowance that kept a lent one from being tried.
  throw lastError ?? overQuota;
}

/**
 * Moves the job's audio into `media/<videoId>/`. Transcribing again from the kept audio replaces
 * it with the new copy only now, after everything that reads the input is done; when the audio is
 * the kept file itself, it stays where it is.
 */
function keepAudio(ctx: JobContext, videoId: string, audioPath: string) {
  const dir = join(ctx.paths.media, videoId);
  mkdirSync(dir, { recursive: true });
  const name = `audio${extname(audioPath).toLowerCase() || ".bin"}`;
  const target = join(dir, name);
  if (audioPath !== target) {
    try {
      renameSync(audioPath, target);
    } catch {
      copyFileSync(audioPath, target);
    }
  }
  return { name, path: join(videoId, name), bytes: statSync(target).size, mime: audioMime(name) };
}

/**
 * The video's cover, as soon as its media is in: the platform's or the page's cover when there is
 * one (it is the picture people know the video by), else what the media itself carries (a frame,
 * embedded artwork). Never fails the transcription; only the job's own abort passes through.
 */
async function keepCover(ctx: JobContext, video: VideoRow, fetched: FetchedMedia): Promise<void> {
  const source = fetched.coverUrl ?? video.coverSource;
  try {
    if (source) {
      try {
        const file = await ctx.platforms.fetchCover(source, join(ctx.workDir, "cover"), ctx.signal);
        saveCover(ctx.db, ctx.paths, video.id, file, source, ctx.now());
        return;
      } catch (error) {
        if (ctx.signal.aborted || !fetched.coverPath) throw error;
      }
    }
    if (fetched.coverPath)
      saveCover(ctx.db, ctx.paths, video.id, fetched.coverPath, null, ctx.now());
  } catch (error) {
    if (ctx.signal.aborted) throw error;
  }
}

/**
 * fetch → platform subtitles or ASR → store transcript (revision + 1) → queue notes if the owner
 * has an LLM → keep the audio for the player until it expires. When a lent key did the
 * recognition, the audio's length is counted against the owner's allowance in the same
 * transaction that finishes the job: once per job, and never for one that failed.
 */
export async function runTranscribe(ctx: JobContext): Promise<void> {
  const hold = allowanceHold(ctx);
  try {
    await transcribe(ctx, hold);
  } finally {
    hold.release();
  }
}

async function transcribe(ctx: JobContext, hold: AllowanceHold): Promise<void> {
  const { db, job, settings } = ctx;
  const video = videoById(db, job.videoId);
  if (!video) throw new JobFailure("canceled", "视频已被删除");
  const input = mediaInput(db, video, ctx.paths, mediaRetentionMs(db), ctx.now());

  ctx.progress("fetching", 0);
  const fetched = await ctx.platforms.fetchMedia(input, ctx.workDir, ctx.signal, (p) =>
    ctx.progress("fetching", p),
  );
  if (fetched.durationMs > settings.maxDurationMs) {
    throw new JobFailure(
      "media_too_long",
      `视频长 ${Math.round(fetched.durationMs / 60_000)} 分钟，超过 ${Math.round(settings.maxDurationMs / 60_000)} 分钟上限`,
    );
  }
  // Known as soon as the media is fetched, so the library shows the real title and length
  // even if recognition fails afterwards.
  updateVideo(db, video.id, {
    durationMs: fetched.durationMs,
    ...(fetched.title && !video.titleEdited ? { title: fetched.title.slice(0, 200) } : {}),
    updatedAt: new Date(ctx.now()),
  });
  await keepCover(ctx, video, fetched);

  let result: Speech & { origin: TranscriptOrigin; sponsored: boolean };
  if (fetched.subtitles && fetched.subtitles.length > 0) {
    result = {
      origin: "platform_subtitles",
      engine: null,
      language: null,
      segments: fetched.subtitles,
      sponsored: false,
    };
  } else {
    ctx.progress("transcribing", 0);
    const audio = { path: fetched.audioPath, durationMs: fetched.durationMs };
    result = { origin: "asr", ...(await recognizeSpeech(ctx, audio, hold)) };
  }
  const segments = normalizeSegments(result.segments);
  if (segments.length === 0) throw new JobFailure("asr_failed", "没有识别出任何文字");

  const kept = keepAudio(ctx, video.id, fetched.audioPath);
  const at = ctx.now();
  db.transaction(
    (tx) => {
      if (!finishJob(tx, job.id, settings.workerId, { state: "succeeded" }, at))
        throw new LeaseLost();
      recordTranscript(
        tx,
        video,
        { origin: result.origin, engine: result.engine, language: result.language, segments },
        at,
      );
      if (result.sponsored) {
        const seconds = meteredSeconds(fetched.durationMs);
        addSponsoredSeconds(tx, job.userId, usageMonth(at), seconds, at);
      }
      updateVideo(tx, video.id, {
        durationMs: fetched.durationMs,
        language: result.language ?? video.language,
        ...(fetched.title && !video.titleEdited ? { title: fetched.title.slice(0, 200) } : {}),
        updatedAt: new Date(at),
      });
      saveMediaFile(tx, {
        videoId: video.id,
        path: kept.path,
        mime: kept.mime,
        bytes: kept.bytes,
        // Not read any more (see `mediaExpiry`); far in the future while audio is kept for good.
        expiresAt: new Date(at + (mediaRetentionMs(tx) ?? KEPT_FOR_GOOD_MS)),
        createdAt: new Date(at),
      });
    },
    { behavior: "immediate" },
  );
  // Transcribed: the original upload or download is no longer needed, nor an earlier copy of the
  // audio under another name; the kept audio is.
  rmSync(join(ctx.paths.sources, video.id), { recursive: true, force: true });
  const dir = join(ctx.paths.media, video.id);
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (name !== kept.name) rmSync(join(dir, name), { force: true });
  }
}
