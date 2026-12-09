/** What the server passes to `createPlatforms`. Every field is optional; defaults match the project decisions. */
export type PlatformsConfig = {
  /** ffmpeg executable. Default `"ffmpeg"` (resolved through PATH). */
  ffmpegPath?: string;
  /** ffprobe executable. Default `"ffprobe"`. */
  ffprobePath?: string;
  /** Longest video accepted, checked against platform metadata and ffprobe. Default 3 hours. */
  maxDurationMs?: number;
  /**
   * Largest file the server downloads itself (bilibili audio, a douyin video, public media).
   * Default 4 GiB.
   */
  maxDownloadBytes?: number;
  /** Largest extension-captured audio file (douyin, xiaoe). Default 512 MiB, never above `maxDownloadBytes`. */
  maxEphemeralBytes?: number;
  /**
   * Most bytes read for one 小鹅通 replay line, its segments together (they carry the video too:
   * a 2-hour 1080p replay was 1.41 GB, a 48-minute one 1.2 GB). Default 8 GiB. Not bound by
   * `maxDownloadBytes`: the segments are never kept, only the sound taken from them.
   */
  maxReplayBytes?: number;
  /** Replay segments downloaded at once. Default 6, at most 16. */
  replayConcurrency?: number;
  /**
   * Sent to bilibili, b23.tv, v.douyin.com and public media hosts. Bilibili answers 412 to
   * browser-like agents, so this one names itself. Default `"Verbatim/1.0"`.
   */
  platformUserAgent?: string;
  /**
   * Sent to ASR/LLM providers and to the douyin/xiaoe audio and replay CDNs. Relays behind Cloudflare block
   * library-default agents, so this one looks like a browser. Default `"Mozilla/5.0 (compatible; Verbatim/1.0)"`.
   */
  providerUserAgent?: string;
  /**
   * Sent with the server's own Douyin requests (the player's detail request, the video and cover
   * downloads) in place of a desktop Chrome of the current version (`douyinUserAgent`), for when
   * Douyin turns that away. Default: none, the current Chrome.
   */
  douyinUserAgent?: string;
  /**
   * Most recognition requests in flight per transcription. Default 16, at most 16. A 百炼 request
   * lasts about a sixth of its audio, so this is what sets the speed of a long video: sixteen
   * one-minute chunks at a time are about 100 requests a minute, of the 600 百炼 allows. Engines
   * that answer in a second keep to 4 whatever this says (see `OPENAI_MAX_LANES`).
   */
  asrConcurrency?: number;
  /**
   * LLM requests in flight while condensing a transcript too long to write up in one request
   * (over about 45 minutes of talk). Default 12, at most 16: a 3½-hour lesson makes about nine
   * outlines, all sent at once (at 4, three rounds took about two minutes on 2026-12-09). Drops to
   * 1 on 429/5xx and comes back up once requests go through again (to half after a rate limit).
   */
  notesConcurrency?: number;
  /** Replaces the global fetch; tests use it to script responses without a network. */
  fetch?: typeof fetch;
};

export type ResolvedConfig = Required<Omit<PlatformsConfig, "douyinUserAgent">> & {
  douyinUserAgent: string | null;
};

export function resolveConfig(config: PlatformsConfig = {}): ResolvedConfig {
  const maxDownloadBytes = config.maxDownloadBytes ?? 4 * 1024 ** 3;
  return {
    ffmpegPath: config.ffmpegPath ?? "ffmpeg",
    ffprobePath: config.ffprobePath ?? "ffprobe",
    maxDurationMs: config.maxDurationMs ?? 3 * 60 * 60 * 1000,
    maxDownloadBytes,
    maxEphemeralBytes: Math.min(config.maxEphemeralBytes ?? 512 * 1024 ** 2, maxDownloadBytes),
    maxReplayBytes: config.maxReplayBytes ?? 8 * 1024 ** 3,
    replayConcurrency: clampInt(config.replayConcurrency ?? 6, 1, 16),
    platformUserAgent: config.platformUserAgent ?? "Verbatim/1.0",
    providerUserAgent: config.providerUserAgent ?? "Mozilla/5.0 (compatible; Verbatim/1.0)",
    douyinUserAgent: config.douyinUserAgent?.trim() || null,
    asrConcurrency: clampInt(config.asrConcurrency ?? 16, 1, 16),
    notesConcurrency: clampInt(config.notesConcurrency ?? 12, 1, 16),
    fetch: config.fetch ?? fetch,
  };
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}
