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
import type { SegmentInput, TranscriptOrigin } from "@verbatim/contract";
import {
  audioMime,
  type Credentials,
  type FetchedMedia,
  JobFailure,
  type MediaInput,
  normalizeSegments,
} from "@verbatim/core";
import {
  type DataPaths,
  finishJob,
  loadCredentials,
  recordTranscript,
  saveMediaFile,
  updateVideo,
  type VideoRow,
  videoById,
} from "@verbatim/db";
import { type JobContext, LeaseLost } from "../context";
import { saveCover } from "../covers";

/** Where the worker reads a video's audio from: the platform itself, or the kept original file. */
export function mediaInput(video: VideoRow, paths: DataPaths): MediaInput {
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
  const dir = join(paths.sources, video.id);
  const name = existsSync(dir) ? readdirSync(dir)[0] : undefined;
  if (!name) {
    throw new JobFailure(
      "source_unavailable",
      "原始音频已经不在了，请重新上传或用浏览器扩展重新导入",
    );
  }
  return { kind: "file", path: join(dir, name), filename: name };
}

/** Adapters must not echo keys, but if one does, the key never reaches the database. */
export function redactKey(error: unknown, credentials: Credentials): unknown {
  if (error instanceof JobFailure && error.detail?.includes(credentials.apiKey)) {
    return new JobFailure(error.code, error.detail.replaceAll(credentials.apiKey, "***"));
  }
  return error;
}

type Speech = { segments: SegmentInput[]; language: string | null; engine: string | null };

/** `asr_primary`, then `asr_backup` if the primary fails (or is not set). */
async function recognizeSpeech(
  ctx: JobContext,
  audio: { path: string; durationMs: number },
): Promise<Speech> {
  const { db, box, job } = ctx;
  const slots = [
    loadCredentials(db, box, job.userId, "asr_primary"),
    loadCredentials(db, box, job.userId, "asr_backup"),
  ].filter((c): c is Credentials => c !== null);
  if (slots.length === 0) {
    throw new JobFailure("asr_not_configured", "请先在设置里配置语音识别服务");
  }
  let lastError: unknown;
  for (const credentials of slots) {
    try {
      return await ctx.platforms.transcribe(audio, credentials, ctx.signal, (p) =>
        ctx.progress("transcribing", p),
      );
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      lastError = redactKey(error, credentials);
    }
  }
  throw lastError;
}

function keepAudio(ctx: JobContext, videoId: string, audioPath: string) {
  const dir = join(ctx.paths.media, videoId);
  mkdirSync(dir, { recursive: true });
  const name = `audio${extname(audioPath).toLowerCase() || ".bin"}`;
  const target = join(dir, name);
  try {
    renameSync(audioPath, target);
  } catch {
    copyFileSync(audioPath, target);
  }
  return { path: join(videoId, name), bytes: statSync(target).size, mime: audioMime(name) };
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
 * has an LLM → keep the audio for the player until it expires.
 */
export async function runTranscribe(ctx: JobContext): Promise<void> {
  const { db, job, settings } = ctx;
  const video = videoById(db, job.videoId);
  if (!video) throw new JobFailure("canceled", "视频已被删除");
  const input = mediaInput(video, ctx.paths);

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

  let result: Speech & { origin: TranscriptOrigin };
  if (fetched.subtitles && fetched.subtitles.length > 0) {
    result = {
      origin: "platform_subtitles",
      engine: null,
      language: null,
      segments: fetched.subtitles,
    };
  } else {
    ctx.progress("transcribing", 0);
    result = {
      origin: "asr",
      ...(await recognizeSpeech(ctx, { path: fetched.audioPath, durationMs: fetched.durationMs })),
    };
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
        expiresAt: new Date(at + settings.mediaRetentionMs),
        createdAt: new Date(at),
      });
    },
    { behavior: "immediate" },
  );
  // Transcribed: the original upload or download is no longer needed; the kept audio is.
  rmSync(join(ctx.paths.sources, video.id), { recursive: true, force: true });
}
