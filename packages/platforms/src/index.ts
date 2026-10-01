import { mkdir } from "node:fs/promises";
import type { Platforms } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { transcribe } from "./asr/transcribe";
import { type PlatformsConfig, resolveConfig } from "./config";
import { writeNotes } from "./llm/notes";
import { prepareAudio } from "./media/prepare";
import { steadyProgress } from "./progress";
import { listModels, testProvider } from "./providers/settings";
import { createRecognizer } from "./recognize";
import { fetchBilibili, GuestCookie } from "./sources/bilibili";
import { downloadEphemeral } from "./sources/ephemeral";
import { fetchPublicMedia } from "./sources/public-media";

export type { PlatformsConfig } from "./config";
/** For the settings route: reject a typed provider address before saving it. */
export { checkBaseUrl } from "./net/url-safety";

/**
 * The real `Platforms`: bilibili and public media fetched by the server, douyin/xiaoe audio
 * handed over by the extension, 百炼 and OpenAI-compatible speech recognition, and notes from an
 * OpenAI-compatible LLM. Stateless apart from bilibili's guest cookie.
 */
export function createPlatforms(options: PlatformsConfig = {}): Platforms {
  const config = resolveConfig(options);
  const tools = { ffmpeg: config.ffmpegPath, ffprobe: config.ffprobePath };
  const platformHttp = { fetch: config.fetch, userAgent: config.platformUserAgent };
  const providerHttp = { fetch: config.fetch, userAgent: config.providerUserAgent };
  const media = {
    ...platformHttp,
    tools,
    maxDurationMs: config.maxDurationMs,
    maxDownloadBytes: config.maxDownloadBytes,
  };
  const cookies = new GuestCookie();

  return {
    recognize: createRecognizer(platformHttp),

    downloadEphemeral: (source, mediaUrl, destDir, signal) =>
      downloadEphemeral(
        { ...providerHttp, maxBytes: config.maxEphemeralBytes },
        source,
        mediaUrl,
        destDir,
        signal,
      ),

    async fetchMedia(input, workDir, signal, reportProgress) {
      const onProgress = steadyProgress(reportProgress);
      await mkdir(workDir, { recursive: true });
      if (input.kind === "file") {
        const audio = await prepareAudio(tools, input.path, workDir, config.maxDurationMs, signal);
        onProgress(100);
        return { title: null, ...audio, subtitles: null };
      }
      const { source } = input;
      if (source.platform === "bilibili") {
        return fetchBilibili(media, cookies, source, workDir, signal, onProgress);
      }
      if (source.platform === "web") {
        return fetchPublicMedia(media, source, workDir, signal, onProgress);
      }
      throw new JobFailure("source_unsupported", "该平台的内容需要通过浏览器扩展导入");
    },

    transcribe: (audio, credentials, signal, onProgress) =>
      transcribe(
        { ...providerHttp, tools, concurrency: config.asrConcurrency },
        audio,
        credentials,
        signal,
        steadyProgress(onProgress),
      ),

    writeNotes: (input, credentials, signal, onProgress, onDraft) =>
      writeNotes(
        { ...providerHttp, concurrency: config.notesConcurrency },
        input,
        credentials,
        signal,
        steadyProgress(onProgress),
        onDraft,
      ),

    testProvider: (slot, credentials, signal) =>
      testProvider(providerHttp, slot, credentials, signal),

    listModels: (slot, credentials, signal) => listModels(providerHttp, slot, credentials, signal),
  };
}
