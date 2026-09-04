/**
 * B 站页内播放。
 *
 * B 站的外链播放器没有公开的 IFrame API：postMessage 不通，拿不到 play/pause，
 * 也拿不到当前时间。它只开放 URL 参数（`t=` 与 `autoplay=`）。所以：
 *
 *   跳到某一刻 = 带着新的 t= 重新载入 iframe（约 1 秒缓冲）
 *   播放 / 暂停 = 同样是重载，只换 autoplay
 *   当前位置    = **拿不到**，只能按「起点 + 墙上时钟」估算
 *
 * 估算值只用来算「暂停后再播从哪继续」——这个用途下它误差有界。
 * 但它**不上报给 publishPosition**：用户在 iframe 里自己拖了进度条、或者
 * 缓冲卡了两秒，估算就会漂，而 T3 的播放跟随高亮拿到漂移的位置会把用户带到
 * 错误的句子上。宁可这个平台没有跟随高亮，也不要一个自信的错误。
 * （老实现同样没有为 B 站做跟随高亮，这里是保留其结论并写清理由。）
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { biliEmbedUrl } from "./sources";
import type { PlayerHost } from "./host";
import styles from "./player.module.css";

export function BiliSurface({ host, bvid }: { host: PlayerHost; bvid: string }) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  // 播放状态是我们自己记的账，不是从播放器读的——见文件抬头。
  const anchor = useRef({ seconds: 0, startedAt: 0, playing: false });
  const [playing, setPlaying] = useState(false);
  const { register } = host;

  const estimate = useCallback(() => {
    const { seconds, startedAt, playing: isPlaying } = anchor.current;
    const elapsed = isPlaying && startedAt ? (performance.now() - startedAt) / 1000 : 0;
    return Math.max(0, seconds + elapsed);
  }, []);

  const apply = useCallback((seconds: number, shouldPlay: boolean) => {
    const node = frame.current;
    if (!node) return false;
    anchor.current = {
      seconds: Math.max(0, Number(seconds) || 0),
      startedAt: performance.now(),
      playing: shouldPlay,
    };
    node.src = biliEmbedUrl(bvid, anchor.current.seconds, shouldPlay);
    setPlaying(shouldPlay);
    return true;
  }, [bvid]);

  useEffect(() => {
    // iframe 一插进 DOM 就能接受新的 src，不存在「还没就绪」的中间态，
    // 所以直接注册——深链会在这一刻立即定位到目标秒数。
    return register({
      seek: (seconds) => apply(seconds, true),
      toggle: () => apply(estimate(), !anchor.current.playing),
      // 没有 nudge：±5 秒要先知道当前在哪，而这里只有估算值。
      // 用估算值做相对跳转会把误差累积起来，按三下就明显跑偏。
    });
  }, [register, apply, estimate]);

  return (
    <div className={styles.surface}>
      <iframe
        ref={frame}
        className={styles.frame}
        src={biliEmbedUrl(bvid, 0, false)}
        title="B 站播放器"
        // 只用 allow：同时写 allowFullScreen 会让 Chrome 每次挂载都警告
        // 「Allow attribute will take precedence over 'allowfullscreen'」。
        allow="autoplay; fullscreen"
      />
      {/* 覆盖层只做一件事：把「点画面 = 播放/暂停」这个最基本的期待补回来。
          B 站内嵌页自己的中央按钮会跳转到 bilibili.com，把用户从阅读里带走。
          底部那条官方控制栏仍然可以直接操作。 */}
      <button
        type="button"
        className={styles.surfaceToggle}
        aria-pressed={playing}
        aria-label={playing ? "暂停 B 站视频" : "播放 B 站视频"}
        onClick={() => apply(estimate(), !anchor.current.playing)}
      >
        <span className={styles.surfaceToggleIcon} aria-hidden="true">
          {playing ? "❚❚" : "▶"}
        </span>
      </button>
    </div>
  );
}
