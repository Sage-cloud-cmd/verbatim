// Which player a video gets, and the embed URLs. Pure functions; no DOM.
import type { VideoDetail } from "@verbatim/contract";

export function bvidOf(source: string | null): string | null {
  return /\/video\/(BV[0-9A-Za-z]+)/.exec(source ?? "")?.[1] ?? null;
}

export function youtubeIdOf(source: string | null): string | null {
  const text = source ?? "";
  return (
    /[?&]v=([A-Za-z0-9_-]{6,20})/.exec(text)?.[1] ??
    /youtu\.be\/([A-Za-z0-9_-]{6,20})/.exec(text)?.[1] ??
    /youtube\.com\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,20})/.exec(text)?.[1] ??
    null
  );
}

export function douyinIdOf(source: string | null): string | null {
  return (
    /^https:\/\/(?:www\.|m\.)?douyin\.com\/video\/([0-9]{8,32})\/?(?:[?#]|$)/.exec(
      source ?? "",
    )?.[1] ?? null
  );
}

/** The Bilibili embed has no JS API; seeking means reloading with `t=`. */
export function biliEmbedUrl(bvid: string, seconds: number, autoplay: boolean): string {
  const t = Math.max(0, Math.floor(seconds));
  return (
    `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}` +
    `&page=1&danmaku=0&autoplay=${autoplay ? 1 : 0}&high_quality=1${t ? `&t=${t}` : ""}`
  );
}

export function douyinEmbedUrl(videoId: string): string {
  return `https://open.douyin.com/player/video?vid=${encodeURIComponent(videoId)}&autoplay=0`;
}

/** The Douyin embed renders a fixed desktop canvas; the stage scales it to fit. */
export const DOUYIN_EMBED = { width: 1280, height: 755 };

export type Playback =
  | { kind: "bilibili"; id: string }
  | { kind: "youtube"; id: string }
  | { kind: "douyin"; id: string }
  | { kind: "media" }
  | { kind: "origin"; url: string }
  | { kind: "none" };

/** The platform's own player where one exists, then our stored audio, then a link to the source. */
export function choosePlayback(video: VideoDetail, preferAudio: boolean): Playback {
  const media = video.media.available;
  if (preferAudio && media) return { kind: "media" };
  const src = video.sourceUrl;
  if (video.platform === "bilibili") {
    const id = bvidOf(src);
    if (id) return { kind: "bilibili", id };
  }
  if (video.platform === "youtube") {
    const id = youtubeIdOf(src);
    if (id) return { kind: "youtube", id };
  }
  if (video.platform === "douyin") {
    const id = douyinIdOf(src);
    if (id) return { kind: "douyin", id };
  }
  if (media) return { kind: "media" };
  if (src) return { kind: "origin", url: src };
  return { kind: "none" };
}

/**
 * Which of the two a viewer who has never chosen gets, where both exist: our audio only where the
 * platform's player cannot jump at all (Douyin's), so that timestamps work from the first click.
 */
export function audioByDefault(video: VideoDetail): boolean {
  return choosePlayback(video, false).kind === "douyin";
}

/** Whether both an embed and our own audio exist, so the viewer can switch. */
export function canSwitchToAudio(video: VideoDetail): boolean {
  return video.media.available && choosePlayback(video, false).kind !== "media";
}
