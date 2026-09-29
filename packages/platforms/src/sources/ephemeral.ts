import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { RecognizedSource } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { download } from "../net/download";
import type { Fetch } from "../net/http";

export type EphemeralContext = { fetch: Fetch; userAgent: string; maxBytes: number };

const MAX_URL_LENGTH = 12_000;

/**
 * The short-lived signed audio address the extension captured, if it points where that
 * platform really serves audio: douyin's audio-only objects on `douyinvod.com`, or xiaoe's MP3
 * on exactly `encrypt-k-vod.xet.tech`. Always https, no credentials, default port.
 */
export function checkEphemeralUrl(
  platform: RecognizedSource["platform"],
  value: string,
): URL | null {
  if (value.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const path = url.pathname.toLowerCase();
  if (platform === "douyin") {
    const trusted = host === "douyinvod.com" || host.endsWith(".douyinvod.com");
    return trusted && path.includes("audio") ? url : null;
  }
  if (platform === "xiaoe") {
    return host === "encrypt-k-vod.xet.tech" && path.endsWith(".mp3") ? url : null;
  }
  return null;
}

/**
 * Downloads extension-captured audio during the import request. No redirects, 512 MiB at most.
 * The URL exists only inside this call: failures describe the platform, never the address.
 */
export async function downloadEphemeral(
  ctx: EphemeralContext,
  source: RecognizedSource,
  mediaUrl: string,
  destDir: string,
  signal: AbortSignal,
): Promise<{ path: string; bytes: number }> {
  if (source.platform !== "douyin" && source.platform !== "xiaoe") {
    throw new JobFailure("source_unsupported", "只有抖音和小鹅通支持由扩展提供音频");
  }
  const douyin = source.platform === "douyin";
  const label = douyin ? "抖音音频" : "小鹅通音频";
  const url = checkEphemeralUrl(source.platform, mediaUrl);
  if (url === null) {
    throw new JobFailure("source_unsupported", `页面提供的不是可信的${label}地址`);
  }
  await mkdir(destDir, { recursive: true });
  const path = join(destDir, `${crypto.randomUUID()}.${douyin ? "m4a" : "mp3"}`);
  const { bytes } = await download({
    fetch: ctx.fetch,
    url,
    headers: {
      "User-Agent": ctx.userAgent,
      Accept: "audio/*,video/mp4;q=0.9,application/octet-stream;q=0.8",
      "Accept-Encoding": "identity",
      Referer: douyin ? "https://www.douyin.com/" : source.canonicalUrl,
    },
    maxBytes: ctx.maxBytes,
    // Douyin labels its audio-only MP4 track video/mp4 now and then.
    acceptContentType: (type) =>
      type.startsWith("audio/") ||
      type.endsWith("octet-stream") ||
      (douyin && type === "video/mp4"),
    onStatus: (status) =>
      [401, 403, 404, 410].includes(status)
        ? new JobFailure("source_unavailable", `${label}链接已失效，请刷新视频页后重新导入`)
        : new JobFailure("download_failed", `${label}下载失败（HTTP ${status}）`),
    dest: path,
    label,
    totalMs: 15 * 60_000,
    signal,
  });
  return { path, bytes };
}
