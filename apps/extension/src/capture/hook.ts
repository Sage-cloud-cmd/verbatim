import type { MediaCapture, MediaSighting } from "./media";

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
  | { source: typeof MEDIA_SOURCE; type: "request"; platform: "douyin" | "xiaoe"; videoId: string }
  /**
   * The hook has no address for this video: `seen` when the page's details for it arrived and
   * name no usable audio, false when nothing about it has been seen (yet).
   */
  | {
      source: typeof MEDIA_SOURCE;
      type: "none";
      platform: "douyin" | "xiaoe";
      videoId: string;
      seen: boolean;
    };

/** How the hook talks to the content script: the page's own `postMessage`, or a test's wiring. */
export type HookIo = {
  post: (envelope: MediaEnvelope) => void;
  /** Calls `asked` whenever the content script asks about a video. */
  listen: (asked: (videoId: string) => void) => void;
};

function pageIo(platform: "douyin" | "xiaoe"): HookIo {
  return {
    post: (envelope) => window.postMessage(envelope, location.origin),
    listen: (asked) =>
      window.addEventListener("message", (event) => {
        const data = event.data as Partial<MediaEnvelope> | null;
        if (event.source !== window || event.origin !== location.origin) return;
        if (data?.source !== MEDIA_SOURCE || data.type !== "request" || data.platform !== platform)
          return;
        if (typeof data.videoId === "string") asked(data.videoId);
      }),
  };
}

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
 * Keeps what the page's detail responses said per video and tells the content script — right away,
 * and again whenever it asks (it may start after the response arrived): the audio address, that
 * the details name none, or that nothing about the video has been seen. The last two used to be
 * the same silence, and a lesson without separate audio looked like a page that needed a moment.
 * Single-page sites may load a video's details before the address bar names it, so every video is
 * kept and the content script matches against the page when it asks.
 */
export function publishCaptures(
  platform: "douyin" | "xiaoe",
  read: (payload: unknown) => MediaSighting | null,
  io: HookIo = pageIo(platform),
): (payload: unknown) => void {
  /** Per video: its audio, or null for details seen without any. */
  const latest = new Map<string, MediaCapture | null>();
  const tell = (videoId: string) => {
    const capture = latest.get(videoId);
    if (capture) io.post({ source: MEDIA_SOURCE, type: "capture", platform, capture });
    else {
      const seen = latest.has(videoId);
      io.post({ source: MEDIA_SOURCE, type: "none", platform, videoId, seen });
    }
  };
  io.listen(tell);
  return (payload) => {
    const sighting = read(payload);
    if (!sighting) return;
    // Details without audio never displace an address already seen for the same video.
    if (sighting.capture || !latest.get(sighting.videoId)) {
      latest.set(sighting.videoId, sighting.capture);
    }
    if (latest.size > 20) latest.delete(latest.keys().next().value as string);
    tell(sighting.videoId);
  };
}
