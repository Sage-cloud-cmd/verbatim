import type { MediaCapture } from "./media";

// Main-world side of the douyin / xiaoe capture. Runs before the page's own scripts, watches only
// the one API response that names the audio track, and posts a tiny envelope to the extension's
// content script. Cookies, headers and the rest of the response never leave the page.

export const MEDIA_SOURCE = "verbatim-media";

export type MediaEnvelope =
  | {
      source: typeof MEDIA_SOURCE;
      type: "capture";
      platform: "douyin" | "xiaoe";
      capture: MediaCapture;
    }
  | { source: typeof MEDIA_SOURCE; type: "request"; platform: "douyin" | "xiaoe"; videoId: string };

/** Calls `onJson` with every JSON body of a response whose URL `isTarget` accepts. */
export function watchResponses(
  isTarget: (url: URL) => boolean,
  onJson: (payload: unknown) => void,
): void {
  const matches = (value: unknown): boolean => {
    try {
      const raw =
        typeof value === "string"
          ? value
          : value instanceof URL
            ? value.href
            : (value as Request)?.url;
      return typeof raw === "string" && isTarget(new URL(raw, location.href));
    } catch {
      return false;
    }
  };

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function verbatimFetch(this: unknown, ...args: Parameters<typeof fetch>) {
      const pending = originalFetch.apply(this, args);
      if (matches(args[0])) {
        pending
          .then((response) => response.clone().json())
          .then(onJson)
          .catch(() => undefined);
      }
      return pending;
    } as typeof fetch;
  }

  const watched = new WeakSet<XMLHttpRequest>();
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function verbatimOpen(
    this: XMLHttpRequest,
    ...args: Parameters<XMLHttpRequest["open"]>
  ) {
    if (matches(args[1])) watched.add(this);
    else watched.delete(this);
    return (originalOpen as (...a: unknown[]) => void).apply(this, args);
  } as XMLHttpRequest["open"];
  XMLHttpRequest.prototype.send = function verbatimSend(this: XMLHttpRequest, ...args) {
    if (watched.has(this)) {
      this.addEventListener(
        "load",
        () => {
          try {
            onJson(this.responseType === "json" ? this.response : JSON.parse(this.responseText));
          } catch {
            // Not JSON, or not readable: nothing to capture.
          }
        },
        { once: true },
      );
    }
    return originalSend.apply(this, args);
  };
}

/**
 * Keeps the latest capture per video and posts it to the content script — right away, and again
 * whenever the content script asks (it may start after the response arrived). Single-page sites
 * may load a video's details before the address bar names it, so captures are kept for any video
 * and the content script matches them against the page when asked.
 */
export function publishCaptures(
  platform: "douyin" | "xiaoe",
  read: (payload: unknown, pageVideoId: null) => MediaCapture | null,
): (payload: unknown) => void {
  const latest = new Map<string, MediaCapture>();
  const post = (capture: MediaCapture) =>
    window.postMessage(
      { source: MEDIA_SOURCE, type: "capture", platform, capture } satisfies MediaEnvelope,
      location.origin,
    );
  window.addEventListener("message", (event) => {
    const data = event.data as Partial<MediaEnvelope> | null;
    if (event.source !== window || event.origin !== location.origin) return;
    if (data?.source !== MEDIA_SOURCE || data.type !== "request" || data.platform !== platform)
      return;
    const capture = typeof data.videoId === "string" ? latest.get(data.videoId) : undefined;
    if (capture) post(capture);
  });
  return (payload) => {
    const capture = read(payload, null);
    if (!capture) return;
    latest.set(capture.videoId, capture);
    if (latest.size > 20) latest.delete(latest.keys().next().value as string);
    post(capture);
  };
}
