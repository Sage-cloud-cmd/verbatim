import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { FetchedMedia, Progress, RecognizedSource } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { coverFromMedia } from "../media/cover";
import { prepareAudio } from "../media/prepare";
import type { MediaTools } from "../media/tools";
import { download } from "../net/download";
import type { Fetch } from "../net/http";
import { checkPublicUrl } from "../net/url-safety";
import { MEDIA_EXTENSIONS } from "../recognize";
import { clipTitle } from "../title";

export type PublicMediaContext = {
  fetch: Fetch;
  userAgent: string;
  tools: MediaTools;
  maxDurationMs: number;
  maxDownloadBytes: number;
};

/** Error pages come back as text/html; everything that could be media is let through to ffprobe. */
function looksLikeMedia(type: string): boolean {
  return (
    type.startsWith("audio/") ||
    type.startsWith("video/") ||
    type.endsWith("octet-stream") ||
    type === "application/ogg" ||
    type === "application/mp4"
  );
}

function titleFrom(url: URL): string | null {
  const name = url.pathname.split("/").at(-1) ?? "";
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {}
  const stem = decoded.replace(/\.[^.]+$/, "").trim();
  return stem === "" ? null : clipTitle(stem);
}

/** What differs between sources that are downloaded as a plain media file. */
export type MediaDownload = {
  url: URL;
  /** With the dot, lower case: the work file's extension. */
  extension: string;
  /** Checks a redirect target and returns it, or throws a `JobFailure`. Omit to refuse redirects. */
  followRedirect?: (target: URL) => URL;
  acceptContentType: (type: string) => boolean;
  onStatus: (status: number) => JobFailure;
  label: string;
  /** Null when the address says nothing about what the video is called. */
  title: string | null;
  accept: string;
};

/**
 * Downloads one media file into `workDir` and turns it into the job's audio and cover. The work
 * file is removed afterwards; failure details never contain the address.
 */
export async function downloadMedia(
  ctx: PublicMediaContext,
  plan: MediaDownload,
  workDir: string,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<FetchedMedia> {
  const dest = join(workDir, `source${plan.extension}`);
  try {
    await download({
      fetch: ctx.fetch,
      url: plan.url,
      headers: {
        "User-Agent": ctx.userAgent,
        Accept: plan.accept,
        "Accept-Encoding": "identity",
      },
      followRedirect: plan.followRedirect,
      maxBytes: ctx.maxDownloadBytes,
      acceptContentType: plan.acceptContentType,
      onStatus: plan.onStatus,
      dest,
      label: plan.label,
      totalMs: 60 * 60_000,
      signal,
      onProgress: (fraction) => onProgress(Math.floor(fraction * 80)),
    });
    const audio = await prepareAudio(ctx.tools, dest, workDir, ctx.maxDurationMs, signal);
    const coverPath = await coverFromMedia(ctx.tools, dest, workDir, audio.durationMs, signal);
    onProgress(100);
    return { title: plan.title, ...audio, subtitles: null, coverUrl: null, coverPath };
  } finally {
    await rm(dest, { force: true });
  }
}

/**
 * Any public audio/video URL. Redirects are followed by hand, each hop checked again (at most 6),
 * so a public link cannot bounce the server into a private network.
 */
export async function fetchPublicMedia(
  ctx: PublicMediaContext,
  source: RecognizedSource,
  workDir: string,
  signal: AbortSignal,
  onProgress: Progress,
): Promise<FetchedMedia> {
  const checked = checkPublicUrl(source.canonicalUrl);
  if (!checked.ok) throw new JobFailure("source_unsupported", checked.reason);
  const name = checked.url.pathname.split("/").at(-1) ?? "";
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (!MEDIA_EXTENSIONS.has(extension)) {
    throw new JobFailure("source_unsupported", "链接不是支持的音视频文件");
  }
  return downloadMedia(
    ctx,
    {
      url: checked.url,
      extension,
      followRedirect: (target) => {
        const hop = checkPublicUrl(target);
        if (!hop.ok) throw new JobFailure("download_failed", `媒体链接跳转被拒绝：${hop.reason}`);
        return hop.url;
      },
      acceptContentType: looksLikeMedia,
      onStatus: (status) =>
        [401, 403, 404, 410].includes(status)
          ? new JobFailure("source_unavailable", `媒体链接无法访问（HTTP ${status}）`)
          : new JobFailure("download_failed", `媒体下载失败（HTTP ${status}）`),
      label: "媒体文件",
      title: titleFrom(checked.url),
      accept: "audio/*,video/*",
    },
    workDir,
    signal,
    onProgress,
  );
}
