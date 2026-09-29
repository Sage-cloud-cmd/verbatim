import { MEDIA_SOURCE, type MediaEnvelope } from "../capture/hook";
import {
  isDouyinAudioUrl,
  isXiaoeAudioUrl,
  type MediaCapture,
  trustedCapture,
} from "../capture/media";

const WAIT_MS = 8_000;

/**
 * Isolated-world end of the douyin / xiaoe capture: receives what the main-world hook saw, checks
 * it again (the page can post anything), and hands the capture for the current video on request.
 */
export function createMediaRelay(platform: "douyin" | "xiaoe") {
  const isAudio = platform === "douyin" ? isDouyinAudioUrl : isXiaoeAudioUrl;
  const seen = new Map<string, unknown>();
  const waiters = new Set<() => void>();

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data as Partial<MediaEnvelope> | null;
    if (data?.source !== MEDIA_SOURCE || data.type !== "capture" || data.platform !== platform)
      return;
    const videoId = (data.capture as { videoId?: unknown } | undefined)?.videoId;
    if (typeof videoId !== "string" || videoId.length > 100) return;
    seen.set(videoId, data.capture);
    if (seen.size > 20) seen.delete(seen.keys().next().value as string);
    for (const wake of waiters) wake();
  });

  /** The capture for `videoId`, asking the hook to post it again and waiting a few seconds. */
  return function captureFor(videoId: string): Promise<MediaCapture | null> {
    const current = () => trustedCapture(seen.get(videoId), videoId, isAudio);
    const found = current();
    if (found) return Promise.resolve(found);
    return new Promise((resolve) => {
      const finish = (value: MediaCapture | null) => {
        clearTimeout(timer);
        waiters.delete(check);
        resolve(value);
      };
      const check = () => {
        const capture = current();
        if (capture) finish(capture);
      };
      const timer = setTimeout(() => finish(null), WAIT_MS);
      waiters.add(check);
      window.postMessage(
        { source: MEDIA_SOURCE, type: "request", platform, videoId } satisfies MediaEnvelope,
        location.origin,
      );
    });
  };
}
