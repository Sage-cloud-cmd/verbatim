import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Platform } from "@verbatim/contract";
import { JobFailure, youtubeThumbnail } from "@verbatim/core";
import { COVER_FILE } from "../media/cover";
import { grabFrame, type MediaTools } from "../media/tools";
import { download } from "../net/download";
import type { Fetch } from "../net/http";
import { checkPublicUrl } from "../net/url-safety";
import { type BilibiliHttp, findBilibiliCover, type GuestCookie } from "./bilibili";

export type CoverContext = { fetch: Fetch; userAgent: string; tools: MediaTools };

/** Covers are a few hundred KB; anything near this is not one. */
export const MAX_COVER_BYTES = 8 * 1024 * 1024;

/**
 * Downloads a cover from a public address and re-encodes it as `<destDir>/cover.jpg`, so the bytes
 * that arrived are never served. Redirects are followed by hand, each hop checked again. The
 * address may be signed (Douyin): failure details never contain it.
 */
export async function fetchCover(
  ctx: CoverContext,
  url: string,
  destDir: string,
  signal: AbortSignal,
): Promise<string> {
  const checked = checkPublicUrl(url);
  if (!checked.ok) throw new JobFailure("download_failed", `封面地址不可用：${checked.reason}`);
  await mkdir(destDir, { recursive: true });
  const original = join(destDir, `${crypto.randomUUID()}.download`);
  try {
    await download({
      fetch: ctx.fetch,
      url: checked.url,
      headers: {
        "User-Agent": ctx.userAgent,
        Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
        "Accept-Encoding": "identity",
      },
      followRedirect: (target) => {
        const hop = checkPublicUrl(target);
        if (!hop.ok) throw new JobFailure("download_failed", `封面跳转被拒绝：${hop.reason}`);
        return hop.url;
      },
      maxBytes: MAX_COVER_BYTES,
      acceptContentType: (type) => type.startsWith("image/"),
      expected: "图片",
      onStatus: (status) => new JobFailure("download_failed", `封面下载失败（HTTP ${status}）`),
      dest: original,
      label: "封面",
      totalMs: 30_000,
      signal,
    });
    const cover = join(destDir, COVER_FILE);
    if (!(await grabFrame(ctx.tools, original, cover, { imageOnly: true }, signal))) {
      throw new JobFailure("download_failed", "封面不是可以识别的图片");
    }
    return cover;
  } finally {
    await rm(original, { force: true });
  }
}

/** Where the platform keeps a video's cover: Bilibili's `pic`, YouTube's thumbnail; else null. */
export async function findCover(
  ctx: BilibiliHttp,
  cookies: GuestCookie,
  video: { platform: Platform; sourceUrl: string | null },
  signal: AbortSignal,
): Promise<string | null> {
  if (video.sourceUrl === null) return null;
  if (video.platform === "youtube") return youtubeThumbnail(video.sourceUrl);
  if (video.platform === "bilibili") {
    return findBilibiliCover(ctx, cookies, video.sourceUrl, signal);
  }
  return null;
}
