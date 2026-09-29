import { JobFailure, type Platforms } from "@verbatim/core";
import { fakePlatforms } from "@verbatim/db/testing";

/**
 * Production adapters. Until the platforms lane is merged this is a stub whose every call fails;
 * the integrator replaces the stub with `createPlatforms(...)` from `@verbatim/platforms`.
 * `VERBATIM_FAKE_PLATFORMS=1` swaps in the offline fake for local development (never in production).
 */
export function loadPlatforms(env: Record<string, string | undefined> = process.env): Platforms {
  if (env.VERBATIM_FAKE_PLATFORMS === "1") {
    console.warn("VERBATIM_FAKE_PLATFORMS=1: using fake platforms; no real transcription happens");
    return fakePlatforms();
  }
  const notWired = async (): Promise<never> => {
    throw new JobFailure("internal", "platforms not wired yet");
  };
  return {
    recognize: notWired,
    downloadEphemeral: notWired,
    fetchMedia: notWired,
    transcribe: notWired,
    writeNotes: notWired,
    testProvider: notWired,
    listModels: notWired,
  };
}
