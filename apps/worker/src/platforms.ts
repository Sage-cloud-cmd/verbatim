import type { Platforms } from "@verbatim/core";
import { intFromEnv, runtimeConfig } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { createPlatforms } from "@verbatim/platforms";

type Env = Record<string, string | undefined>;

/** The ffmpeg and ffprobe the worker runs (`VERBATIM_FFMPEG`, `VERBATIM_FFPROBE`, else on PATH). */
export function mediaTools(env: Env = process.env) {
  return {
    ffmpegPath: env.VERBATIM_FFMPEG || "ffmpeg",
    ffprobePath: env.VERBATIM_FFPROBE || "ffprobe",
  };
}

/**
 * The real adapters, with limits read from the same env vars the API reports in `/api/limits`.
 * `VERBATIM_FAKE_PLATFORMS=1` swaps in the offline fake for local development (never in production).
 */
export function loadPlatforms(env: Env = process.env): Platforms {
  if (env.VERBATIM_FAKE_PLATFORMS === "1") {
    console.warn("VERBATIM_FAKE_PLATFORMS=1: using fake platforms; no real transcription happens");
    return fakePlatforms();
  }
  return createPlatforms({
    maxDurationMs: runtimeConfig(env).maxDurationMs,
    maxDownloadBytes: intFromEnv(env, "VERBATIM_MAX_UPLOAD_MB", 4096) * 1024 * 1024,
    ...mediaTools(env),
    asrConcurrency: intFromEnv(env, "VERBATIM_ASR_CONCURRENCY", 16, 1, 16),
    // A whole User-Agent for Douyin, for when the dated Chrome one stops being accepted.
    douyinUserAgent: env.VERBATIM_DOUYIN_USER_AGENT,
  });
}
