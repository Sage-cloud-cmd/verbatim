// Loads YouTube's official IFrame API once. The video stream stays between YouTube and the browser.
const API_SRC = "https://www.youtube.com/iframe_api";
const LOAD_TIMEOUT_MS = 8_000;

export type YouTubePlayer = {
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  playVideo: () => void;
  getCurrentTime: () => number;
  destroy: () => void;
};

export type YouTubeApi = {
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, unknown>;
      events?: { onReady?: () => void; onError?: (event: { data?: number }) => void };
    },
  ) => YouTubePlayer;
};

declare global {
  var YT: YouTubeApi | undefined;
  var onYouTubeIframeAPIReady: (() => void) | undefined;
}

let pending: Promise<YouTubeApi | null> | null = null;

export function loadYouTubeApi(): Promise<YouTubeApi | null> {
  if (globalThis.YT?.Player) return Promise.resolve(globalThis.YT);
  if (pending) return pending;
  pending = new Promise<YouTubeApi | null>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(globalThis.YT?.Player ? globalThis.YT : null);
    };
    const previous = globalThis.onYouTubeIframeAPIReady;
    globalThis.onYouTubeIframeAPIReady = () => {
      previous?.();
      finish();
    };
    const script = document.createElement("script");
    script.src = API_SRC;
    script.async = true;
    script.addEventListener("error", finish, { once: true });
    document.head.append(script);
    window.setTimeout(finish, LOAD_TIMEOUT_MS);
  }).then((result) => {
    if (!result) pending = null; // do not cache a failure; the next mount tries again
    return result;
  });
  return pending;
}
