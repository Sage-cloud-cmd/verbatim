import { cleanTitle, positiveMs } from "./segments";

/**
 * A short-lived signed audio address a page loaded for itself. It travels from the page's main
 * world to the extension and on to the server's import request, and is never stored or logged.
 */
export type MediaCapture = {
  videoId: string;
  title: string;
  durationMs?: number;
  mediaUrl: string;
};

/**
 * What one of the page's own detail responses says about a video: its audio address, or — with
 * `capture` null — that it names none the extension can use. Telling the two apart from "not seen
 * yet" is what lets the person be told at once instead of after a wait.
 */
export type MediaSighting = { videoId: string; capture: MediaCapture | null };

function secureUrl(value: unknown): URL | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 12_000) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443")
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

/** Douyin's separate audio track: `*.douyinvod.com`, with `audio` in the path. */
export function isDouyinAudioUrl(value: unknown): value is string {
  const url = secureUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase();
  return (
    (host === "douyinvod.com" || host.endsWith(".douyinvod.com")) &&
    url.pathname.toLowerCase().includes("audio")
  );
}

/** Xiaoe's lesson audio: an `.mp3` on exactly `encrypt-k-vod.xet.tech`. */
export function isXiaoeAudioUrl(value: unknown): value is string {
  const url = secureUrl(value);
  return (
    url !== null &&
    url.hostname.toLowerCase() === "encrypt-k-vod.xet.tech" &&
    url.pathname.toLowerCase().endsWith(".mp3")
  );
}

type Loose = Record<string, unknown> | undefined;
const obj = (value: unknown): Loose =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** `url_list` is historically an array and lately an object; read only its known fields. */
function urlList(container: Loose): unknown[] {
  const list = container?.url_list;
  if (Array.isArray(list)) return list.slice(0, 20);
  const fields = obj(list);
  return fields ? [fields.main_url, fields.backup_url, fields.fallback_url] : [];
}

/**
 * Reads a `/aweme/v1/web/aweme/detail/` response: the first trusted audio address among
 * `bit_rate_audio[].audio_meta | play_addr`. Null when it is not the details of one video.
 */
export function douyinSighting(payload: unknown): MediaSighting | null {
  const root = obj(payload);
  const detail =
    obj(root?.aweme_detail) ??
    (Array.isArray(root?.aweme_list) ? obj(root.aweme_list[0]) : undefined) ??
    obj(obj(root?.data)?.aweme_detail);
  if (!detail) return null;
  const videoId = String(detail.aweme_id ?? detail.group_id ?? "").trim();
  if (!/^\d{8,32}$/.test(videoId)) return null;
  const video = obj(detail.video);
  const tracks = Array.isArray(video?.bit_rate_audio) ? video.bit_rate_audio.slice(0, 50) : [];
  let mediaUrl: string | undefined;
  for (const track of tracks) {
    const t = obj(track);
    for (const container of [obj(t?.audio_meta), obj(t?.play_addr), t]) {
      mediaUrl ??= urlList(container).find(isDouyinAudioUrl);
    }
  }
  if (!mediaUrl) return { videoId, capture: null };
  const capture: MediaCapture = { videoId, title: cleanTitle(detail.desc, "抖音视频"), mediaUrl };
  const durationMs = positiveMs(detail.duration ?? video?.duration, 1);
  if (durationMs !== undefined) capture.durationMs = durationMs;
  return { videoId, capture };
}

/**
 * Reads an `xe.course.business_go.video.detail_info.get` response. Null when it is not the details
 * of one lesson; a lesson that only has an encrypted video stream comes back without a capture.
 */
export function xiaoeSighting(payload: unknown): MediaSighting | null {
  const info = obj(obj(obj(payload)?.data)?.video_info);
  if (!info) return null;
  const videoId = String(info.resource_id ?? "").trim();
  if (!/^v_[0-9A-Za-z_-]{6,80}$/.test(videoId)) return null;
  const mediaUrl = typeof info.video_audio_url === "string" ? info.video_audio_url.trim() : "";
  if (!isXiaoeAudioUrl(mediaUrl)) return { videoId, capture: null };
  const capture: MediaCapture = { videoId, title: cleanTitle(info.title, "小鹅通课程"), mediaUrl };
  // `video_length` has been seen in both seconds and milliseconds; lessons are far under 10 000 s.
  const raw = Number(info.video_length);
  const durationMs = positiveMs(raw, raw > 10_000 ? 1 : 1000);
  if (durationMs !== undefined) capture.durationMs = durationMs;
  return { videoId, capture };
}

/** Re-checks a capture that crossed from the page's main world, which the page itself can forge. */
export function trustedCapture(
  value: unknown,
  pageVideoId: string,
  isAudio: (url: unknown) => boolean,
): MediaCapture | null {
  const capture = obj(value);
  if (!capture || capture.videoId !== pageVideoId || !isAudio(capture.mediaUrl)) return null;
  const result: MediaCapture = {
    videoId: pageVideoId,
    title: cleanTitle(capture.title, "视频"),
    mediaUrl: capture.mediaUrl as string,
  };
  const durationMs = positiveMs(capture.durationMs, 1);
  if (durationMs !== undefined) result.durationMs = durationMs;
  return result;
}
