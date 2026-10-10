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
  noAudioReason,
  normalizeSegments,
  type SpeakersLater,
} from "@verbatim/core";
import {
  DAY_MS,
  type DataPaths,
  type Db,
  findTranscript,
  finishJob,
  loadCredentials,
  mediaRetentionMs,
  recordTranscript,
  saveMediaFile,
  settleSpeakers,
  storedAudio,
  updateVideo,
  type VideoRow,
  videoById,
} from "@verbatim/db";
import { type JobContext, LeaseLost } from "../context";
import { saveCover } from "../covers";

/**
 * Where the worker reads a video's audio from: the platform itself (Bilibili, public links), else
 * the original file, else the audio kept after an earlier transcription. Douyin is the other way
 * round: what the server already holds first (an extension import, the audio kept last time), and
 * Douyin itself only without it, so that transcribing again does not ask Douyin again.
 */
export function mediaInput(
  db: Db,
  video: VideoRow,
  paths: DataPaths,
  retentionMs: number | null,
  now: number,
): MediaInput {
  const { platform, sourceUrl, sourceKey } = video;
  const fetched = platform === "bilibili" || platform === "web" || platform === "douyin";
  const source: MediaInput | null =
    fetched && sourceUrl && sourceKey
      ? { kind: "source", source: { platform, canonicalUrl: sourceUrl, sourceKey } }
      : null;
  if (source && platform !== "douyin") return source;
  const audio = storedAudio(db, paths, video.id, retentionMs, now);
  if (audio) return { kind: "file", ...audio };
  if (source) return source;
  throw new JobFailure("source_unavailable", noAudioReason(platform));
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

type Speech = {
  segments: SegmentInput[];
  language: string | null;
  engine: string | null;
  speakers?: SpeakersLater;
};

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

/** What a stored transcript is described by, apart from its segments. */
type TranscriptHead = { origin: TranscriptOrigin; engine: string | null; language: string | null };

/**
 * Speakers that arrive after the text was stored as `revision`: the same transcript is stored
 * again with every segment's speaker, which bumps the revision and has the notes rewritten by the
 * usual rules (edited ones are only marked stale). One voice, a failed pass or a worker that is
 * stopping change nothing but the "still being told apart" mark. A transcript that has moved on
 * in the meantime (transcribed again, deleted) is left alone.
 */
async function addSpeakers(
  ctx: Pick<JobContext, "db" | "now" | "log">,
  video: VideoRow,
  revision: number,
  head: TranscriptHead,
  speakers: SpeakersLater,
  signal: AbortSignal,
): Promise<void> {
  const waitingSince = performance.now();
  const stop = () => speakers.cancel();
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  let found: SegmentInput[] | null;
  try {
    found = await speakers.ready;
  } finally {
    signal.removeEventListener("abort", stop);
  }
  const segments = found === null ? [] : normalizeSegments(found);
  const at = ctx.now();
  const outcome = ctx.db.transaction(
    (tx) => {
      const current = findTranscript(tx, video.id);
      if (!current || current.revision !== revision) return "the transcript has moved on";
      if (segments.length === 0) {
        settleSpeakers(tx, video.id, revision);
        return signal.aborted ? "called off" : "nothing to add";
      }
      recordTranscript(tx, video, { ...head, segments }, at);
      return `added to ${segments.length} segments`;
    },
    { behavior: "immediate" },
  );
  const waited = ((performance.now() - waitingSince) / 1000).toFixed(1);
  ctx.log(`speakers for video ${video.id}: ${outcome}, ${waited}s after the text`);
}

/**
 * fetch → platform subtitles or ASR → store transcript (revision + 1) → queue notes if the owner
 * has an LLM → keep the audio for the player until it expires. The cover is fetched beside
 * recognition, and speakers that are not in when the text is are added afterwards (`addSpeakers`):
 * neither holds the text back. Returns where the time went, for the log.
 */
export async function runTranscribe(ctx: JobContext): Promise<string> {
  const { db, job, settings } = ctx;
  const video = videoById(db, job.videoId);
  if (!video) throw new JobFailure("canceled", "视频已被删除");
  const input = mediaInput(db, video, ctx.paths, mediaRetentionMs(db), ctx.now());

  const startedAt = performance.now();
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
  const fetchedAt = performance.now();
  const cover = keepCover(ctx, video, fetched);
  // Awaited below on every path; this only keeps an early rejection from going unhandled.
  cover.catch(() => {});

  let result: Speech & { origin: TranscriptOrigin };
  try {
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
        ...(await recognizeSpeech(ctx, {
          path: fetched.audioPath,
          durationMs: fetched.durationMs,
        })),
      };
    }
  } catch (error) {
    await cover.catch(() => {});
    throw error;
  }
  const recognizedAt = performance.now();

  // From here the speakers are someone's to await or to call off: ours until they are handed to
  // `addSpeakers`.
  let speakers = result.speakers ?? null;
  try {
    await cover;
    const segments = normalizeSegments(result.segments);
    if (segments.length === 0) throw new JobFailure("asr_failed", "没有识别出任何文字");

    const kept = keepAudio(ctx, video.id, fetched.audioPath);
    const head = { origin: result.origin, engine: result.engine, language: result.language };
    const at = ctx.now();
    const revision = db.transaction(
      (tx) => {
        if (!finishJob(tx, job.id, settings.workerId, { state: "succeeded" }, at))
          throw new LeaseLost();
        const stored = recordTranscript(
          tx,
          video,
          { ...head, segments, speakersPending: speakers !== null },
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
          // Not read any more (see `mediaExpiry`); far in the future while audio is kept for good.
          expiresAt: new Date(at + (mediaRetentionMs(tx) ?? KEPT_FOR_GOOD_MS)),
          createdAt: new Date(at),
        });
        return stored.revision;
      },
      { behavior: "immediate" },
    );
    if (speakers !== null) {
      const later = speakers;
      speakers = null;
      ctx.afterwards((signal) => addSpeakers(ctx, video, revision, head, later, signal));
    }
    // Transcribed: the original upload or download is no longer needed, nor an earlier copy of
    // the audio under another name; the kept audio is.
    rmSync(join(ctx.paths.sources, video.id), { recursive: true, force: true });
    const dir = join(ctx.paths.media, video.id);
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (name !== kept.name) rmSync(join(dir, name), { force: true });
    }
    const secs = (from: number, to: number) => `${((to - from) / 1000).toFixed(1)}s`;
    const how =
      result.origin === "asr" ? `recognize ${secs(fetchedAt, recognizedAt)}` : "platform subtitles";
    return (
      `${(fetched.durationMs / 60_000).toFixed(1)} min, fetch ${secs(startedAt, fetchedAt)}, ` +
      `${how}, ${segments.length} segments${result.speakers ? ", speakers to follow" : ""}`
    );
  } catch (error) {
    speakers?.cancel();
    throw error;
  }
}
