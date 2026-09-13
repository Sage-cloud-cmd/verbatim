/**
 * YouTube 页内播放。
 *
 * 与 B 站相反，YouTube 把播放器控制完整开放了出来：精确 seek、播放/暂停、
 * 读当前时间。所以这是四个零存储平台里唯一能做到「页内画面 + 精确定位 +
 * 逐句跟随高亮」的一个。
 *
 * IFrame API 没有 timeupdate 事件，位置只能轮询。500ms 与老实现一致：
 * 再密没有意义（一句话通常两三秒），再疏点一句到高亮之间的空窗就明显了。
 */
import { useEffect, useRef } from "react";

import type { PlayerHost } from "./host";
import { loadYouTubeApi, type YouTubePlayer } from "./youtubeApi";
import styles from "./player.module.css";

/** 与老实现相同的轮询节拍。 */
const POLL_MS = 500;

/**
 * YouTube 的错误码分两类，处理方式必须不同。
 *
 * 100 / 101 / 150 = 这条视频在嵌入播放器里**根本放不了**（已下架、或版权方
 * 关掉了站外嵌入）。此时留着一个永远转不动的黑框毫无意义，交回原站卡片。
 * 2 / 5 = 参数或 HTML5 播放器的一次性故障。它们常在播放中途出现又自行恢复，
 * 把已经就绪的播放器拆掉，会把用户正在看的那一段直接抹掉。
 *
 * 真实浏览器里实测到过：播放器先 onReady，随后在起播时报 150。所以判据不能是
 * 「出过错就拆」，必须按错误码分。
 */
const FATAL_ERRORS = new Set([100, 101, 150]);

export function YouTubeSurface({ host, videoId }: { host: PlayerHost; videoId: string }) {
  const mount = useRef<HTMLDivElement | null>(null);
  const { register, publishPosition, fallback } = host;
  // fallback 只在挂载失败时用一次，放 ref 免得它的引用变化重装整个播放器。
  const bail = useRef(fallback);
  bail.current = fallback;

  useEffect(() => {
    const container = mount.current;
    if (!container) return;
    let disposed = false;
    let player: YouTubePlayer | null = null;
    let ready = false;
    let timer = 0;
    let detach: (() => void) | null = null;

    void loadYouTubeApi().then((api) => {
      if (disposed) return;
      if (!api) {
        // 脚本被墙或超时：不留空白，交回原站卡片。
        bail.current();
        return;
      }
      // YT.Player 会把传进去的元素**替换**成 iframe。交给它一个我们自己建的
      // 临时节点，而不是 React 渲染的那个容器——否则 React 下次更新时会对着
      // 一个已经不存在的子节点做 diff。
      const seat = document.createElement("div");
      seat.className = styles.frame ?? "";
      container.append(seat);
      player = new api.Player(seat, {
        videoId,
        playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
        events: {
          onReady: () => {
            if (disposed || !player) return;
            const current = player;
            detach = register({
              seek: (seconds) => {
                current.seekTo(Math.max(0, seconds), true);
                current.playVideo();
                return true;
              },
              toggle: () => {
                if (current.getPlayerState() === api.PlayerState.PLAYING) current.pauseVideo();
                else current.playVideo();
                return true;
              },
              nudge: (delta) => {
                const now = Number(current.getCurrentTime()) || 0;
                current.seekTo(Math.max(0, now + delta), true);
                return true;
              },
            });
            timer = window.setInterval(() => {
              publishPosition(Number(current.getCurrentTime()) || 0);
            }, POLL_MS);
          },
          onError: (event) => {
            if (disposed) return;
            const code = Number(event?.data);
            // 就绪之前的任何错误都当致命：那意味着画面从没出来过。
            if (!ready || FATAL_ERRORS.has(code)) bail.current();
          },
        },
      });
    });

    return () => {
      disposed = true;
      detach?.();
      if (timer) window.clearInterval(timer);
      try {
        player?.destroy();
      } catch {
        /* 已卸载 */
      }
      container.replaceChildren();
    };
  }, [videoId, register, publishPosition]);

  return <div ref={mount} className={styles.surface} />;
}
