import type { Platforms } from "@verbatim/core";
import { intFromEnv, runtimeConfig } from "@verbatim/db";
import { fakePlatforms } from "@verbatim/db/testing";
import { createPlatforms } from "@verbatim/platforms";

/**
 * The real adapters, with limits read from the same env vars the API reports in `/api/limits`.
 * `VERBATIM_FAKE_PLATFORMS=1` swaps in the offline fake for local development (never in production).
 */
export function loadPlatforms(env: Record<string, string | undefined> = process.env): Platforms {
  if (env.VERBATIM_FAKE_PLATFORMS === "1") {
    console.warn("VERBATIM_FAKE_PLATFORMS=1: using fake platforms; no real transcription happens");
    return fakePlatforms();
  }
  return createPlatforms({
    maxDurationMs: runtimeConfig(env).maxDurationMs,
    maxDownloadBytes: intFromEnv(env, "VERBATIM_MAX_UPLOAD_MB", 4096) * 1024 * 1024,
    // A 小鹅通 replay's segments carry the video too: what one line may send, and how many at once.
    maxReplayBytes: intFromEnv(env, "VERBATIM_MAX_REPLAY_MB", 3072) * 1024 * 1024,
    replayConcurrency: intFromEnv(env, "VERBATIM_REPLAY_CONCURRENCY", 6, 1, 16),
    ffmpegPath: env.VERBATIM_FFMPEG || "ffmpeg",
    ffprobePath: env.VERBATIM_FFPROBE || "ffprobe",
    // A whole User-Agent for Douyin, for when the dated Chrome one stops being accepted.
    douyinUserAgent: env.VERBATIM_DOUYIN_USER_AGENT,
  });
}
