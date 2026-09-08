/**
 * YouTube 官方 IFrame API 的加载。
 *
 * 沿用老实现（static/detail.js 的 ytLoadApi，已删除）：同一个官方脚本地址、同一套
 * 「onYouTubeIframeAPIReady 回调 + onerror 降级 + 8 秒超时」。不换 CDN、
 * 不引第三方包装库——这段代码踩过的坑（脚本被墙时会一直挂着不 reject）
 * 已经体现在那个超时里。
 *
 * 项目边界提醒：服务端不抓取 YouTube 媒体。这里只把 videoId 交给官方 iframe，
 * 视频流始终在 youtube.com 与用户浏览器之间，不经过本服务。
 */

const API_SRC = "https://www.youtube.com/iframe_api";
const LOAD_TIMEOUT_MS = 8000;

export interface YouTubePlayer {
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  getCurrentTime: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

export interface YouTubeApi {
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      playerVars?: Record<string, unknown>;
      events?: { onReady?: () => void; onError?: (event: { data?: number }) => void };
    },
  ) => YouTubePlayer;
  /** 1 = playing。只用到这一个取值，不把整张状态表抄进来。 */
  PlayerState: { PLAYING: number };
}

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
    // 页面上可能已经有别人（老页面的脚本、未来的其他嵌入）注册过这个全局回调，
    // 直接覆盖会把对方挂死。先接住旧的，链式调用。
    const previous = globalThis.onYouTubeIframeAPIReady;
    globalThis.onYouTubeIframeAPIReady = () => {
      if (typeof previous === "function") previous();
      finish();
    };
    const script = document.createElement("script");
    script.src = API_SRC;
    script.async = true;
    script.addEventListener("error", finish, { once: true });
    document.head.append(script);
    window.setTimeout(finish, LOAD_TIMEOUT_MS);
  }).then((api) => {
    if (!api) pending = null; // 失败不缓存：下次挂载还该再试
    return api;
  });
  return pending;
}
