import { tmpdir } from "node:os";

/** What the server passes to `createPlatforms`. Every field is optional; defaults match the project decisions. */
export type PlatformsConfig = {
  /** ffmpeg executable. Default `"ffmpeg"` (resolved through PATH). */
  ffmpegPath?: string;
  /** ffprobe executable. Default `"ffprobe"`. */
  ffprobePath?: string;
  /** Longest video accepted, checked against platform metadata and ffprobe. Default 3 hours. */
  maxDurationMs?: number;
  /** Largest file the server downloads itself (bilibili audio, public media). Default 4 GiB. */
  maxDownloadBytes?: number;
  /** Largest extension-captured audio file (douyin, xiaoe). Default 512 MiB, never above `maxDownloadBytes`. */
  maxEphemeralBytes?: number;
  /**
   * Sent to bilibili, b23.tv, v.douyin.com and public media hosts. Bilibili answers 412 to
   * browser-like agents, so this one names itself. Default `"Verbatim/1.0"`.
   */
  platformUserAgent?: string;
  /**
   * Sent to ASR/LLM providers and to the douyin/xiaoe audio CDNs. Relays behind Cloudflare block
   * library-default agents, so this one looks like a browser. Default `"Mozilla/5.0 (compatible; Verbatim/1.0)"`.
   */
  providerUserAgent?: string;
  /** Recognition requests in flight per transcription. Default 4. */
  asrConcurrency?: number;
  /** LLM requests in flight while condensing a long transcript. Default 2; drops to 1 on 429/5xx. */
  notesConcurrency?: number;
  /** Where `transcribe` keeps scratch files. Default the OS temp directory. */
  tempDir?: string;
  /** Replaces the global fetch; tests use it to script responses without a network. */
  fetch?: typeof fetch;
};

export type ResolvedConfig = Required<PlatformsConfig>;

export function resolveConfig(config: PlatformsConfig = {}): ResolvedConfig {
  const maxDownloadBytes = config.maxDownloadBytes ?? 4 * 1024 ** 3;
  return {
    ffmpegPath: config.ffmpegPath ?? "ffmpeg",
    ffprobePath: config.ffprobePath ?? "ffprobe",
    maxDurationMs: config.maxDurationMs ?? 3 * 60 * 60 * 1000,
    maxDownloadBytes,
    maxEphemeralBytes: Math.min(config.maxEphemeralBytes ?? 512 * 1024 ** 2, maxDownloadBytes),
    platformUserAgent: config.platformUserAgent ?? "Verbatim/1.0",
    providerUserAgent: config.providerUserAgent ?? "Mozilla/5.0 (compatible; Verbatim/1.0)",
    asrConcurrency: clampInt(config.asrConcurrency ?? 4, 1, 8),
    notesConcurrency: clampInt(config.notesConcurrency ?? 2, 1, 4),
    tempDir: config.tempDir ?? tmpdir(),
    fetch: config.fetch ?? fetch,
  };
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}
