import { mkdir } from "node:fs/promises";
import type { Platforms } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { transcribe } from "./asr/transcribe";
import { type PlatformsConfig, resolveConfig } from "./config";
import { writeNotes } from "./llm/notes";
import { writeSeriesOverview } from "./llm/overview";
import { coverFromMedia } from "./media/cover";
import { prepareAudio } from "./media/prepare";
import { steadyProgress } from "./progress";
import { listModels, testProvider } from "./providers/settings";
import { createRecognizer } from "./recognize";
import { bilibiliParts, fetchBilibili, GuestCookie } from "./sources/bilibili";
import { fetchCover, findCover } from "./sources/covers";
import { fetchDouyin } from "./sources/douyin";
import { DouyinGate } from "./sources/douyin-gate";
import { downloadEphemeral } from "./sources/ephemeral";
import { fetchPublicMedia } from "./sources/public-media";
import { fetchXuecheng } from "./sources/xuecheng";

export type { PlatformsConfig } from "./config";
/** For the settings route: reject a typed provider address before saving it. */
export { checkBaseUrl } from "./net/url-safety";

/**
 * The real `Platforms`: bilibili, public douyin videos, public media and 学丞 lesson MP4s fetched
 * by the server, xiaoe (and douyin) audio and 小鹅通 replays handed over by the extension, covers re-encoded from the
 * media or the platform's image, speech recognition by 百炼, 火山引擎, ElevenLabs and
 * OpenAI-compatible APIs, and notes from an OpenAI-compatible LLM. Stateless apart from
 * bilibili's guest cookie and the gate that keeps requests to douyin few and stops them when it
 * refuses.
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
  const douyinGate = new DouyinGate();

  return {
    recognize: createRecognizer(platformHttp),

    downloadEphemeral: (source, mediaUrls, destDir, signal) =>
      downloadEphemeral(
        {
          ...providerHttp,
          maxBytes: config.maxEphemeralBytes,
          replay: {
            tools,
            maxBytes: config.maxReplayBytes,
            maxDurationMs: config.maxDurationMs,
            concurrency: config.replayConcurrency,
            log: (line) => console.log(line),
          },
        },
        source,
        mediaUrls,
        destDir,
        signal,
      ),

    async fetchMedia(input, workDir, signal, reportProgress) {
      const onProgress = steadyProgress(reportProgress);
      await mkdir(workDir, { recursive: true });
      if (input.kind === "file") {
        const audio = await prepareAudio(tools, input.path, workDir, config.maxDurationMs, signal);
        const coverPath = await coverFromMedia(
          tools,
          input.path,
          workDir,
          audio.durationMs,
          signal,
        );
        onProgress(100);
        return { title: null, ...audio, subtitles: null, coverUrl: null, coverPath };
      }
      const { source } = input;
      if (source.platform === "bilibili") {
        return fetchBilibili(media, cookies, source, workDir, signal, onProgress);
      }
      if (source.platform === "douyin") {
        return fetchDouyin(
          { ...media, chromeAgent: config.douyinUserAgent },
          douyinGate,
          source,
          workDir,
          signal,
          onProgress,
        );
      }
      if (source.platform === "web") {
        return fetchPublicMedia(media, source, workDir, signal, onProgress);
      }
      if (source.platform === "xuecheng") {
        return fetchXuecheng(media, source, workDir, signal, onProgress);
      }
      // 小鹅通 and YouTube: only the person's own browser can get at them.
      throw new JobFailure("source_unsupported", "该平台的内容需要通过浏览器扩展导入");
    },

    // Image CDNs (Douyin's too) get the browser-like agent, like the extension-captured audio.
    fetchCover: (url, destDir, signal) =>
      fetchCover({ ...providerHttp, tools }, url, destDir, signal),

    findCover: (video, signal) => findCover(platformHttp, cookies, video, signal),

    bilibiliParts: (source, signal) => bilibiliParts(platformHttp, cookies, source, signal),

    transcribe: (audio, credentials, signal, onProgress, onPartial, options) =>
      transcribe(
        { ...providerHttp, tools, concurrency: config.asrConcurrency },
        audio,
        credentials,
        signal,
        steadyProgress(onProgress),
        onPartial,
        options,
      ),

    writeNotes: (input, credentials, signal, onProgress, live) =>
      writeNotes(
        { ...providerHttp, concurrency: config.notesConcurrency },
        input,
        credentials,
        signal,
        steadyProgress(onProgress),
        live,
      ),

    writeSeriesOverview: (input, credentials, signal) =>
      writeSeriesOverview(providerHttp, input, credentials, signal),

    testProvider: (slot, credentials, signal) =>
      testProvider(providerHttp, slot, credentials, signal),

    listModels: (slot, credentials, signal) => listModels(providerHttp, slot, credentials, signal),
  };
}
