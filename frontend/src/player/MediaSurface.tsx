/**
 * 本地媒体 与 小鹅通 HLS —— 两者共用一个原生 `<video>`。
 *
 * 合成一个组件是有理由的：小鹅通恢复出画面之后，控制面与本地文件完全一样
 * （精确 seek、播放/暂停、±5 秒、timeupdate 上报位置），差别只在「流从哪来」：
 * 本地是 `/api/tasks/{id}/media`，小鹅通是挂到同一个元素上的 hls.js。
 * 拆成两个组件会把同一套播放器逻辑抄两遍，而它们必须永远表现一致。
 *
 * 这是全项目**唯一**允许直接写 `video.currentTime` 的地方之一（另一处是
 * playback.tsx 的契约本体）。其余任何代码要跳时间都得走 `seek()`。
 */
import { useEffect, useRef, useState } from "react";

import { mediaUrl } from "../api/detail";
import { loadHls } from "./hls";
import type { PlayerHost } from "./host";
import styles from "./player.module.css";

export interface MediaSurfaceProps {
  host: PlayerHost;
  /** 本地媒体：任务 id。传了就播 `/api/tasks/{id}/media`。 */
  taskId?: string | undefined;
  /**
   * 小鹅通临时画面地址（已过 trustedXiaoePlaybackUrl）。
   * ⚠ 只允许交给 hls.loadSource，不得进日志、DOM 属性或错误文案。
   */
  hlsUrl?: string | undefined;
  /** 纯音频：叠一张封面卡，免得用户对着一块纯黑等画面出现。 */
  audioTitle?: string | undefined;
  /** 小鹅通流失效时的回调（切回 MP3）。 */
  onStreamLost?: (() => void) | undefined;
}

export function MediaSurface({
  host,
  taskId,
  hlsUrl,
  audioTitle,
  onStreamLost,
}: MediaSurfaceProps) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [failed, setFailed] = useState(false);
  const { register, publishPosition } = host;
  // 回调放 ref：它每次渲染都是新引用，进依赖会让 hls 反复重挂。
  const lost = useRef(onStreamLost);
  lost.current = onStreamLost;

  /* ── 小鹅通：把 HLS 挂到这个 <video> 上 ─────────────────────────────
   *
   * **顺序不能反**：先问 hls.js，拿不到才试原生 HLS。
   * Chrome 对 `canPlayType('application/vnd.apple.mpegurl')` 会回答 "maybe"，
   * 但它其实放不了 m3u8（真实浏览器里实测：native-first 会让小鹅通画面
   * 一挂上就报错回落 MP3，而这个产品的扩展只在 Chrome 上跑）。
   * 老实现 mountXiaoePlayback 就是这个顺序，照抄。
   */
  useEffect(() => {
    const video = ref.current;
    if (!video || !hlsUrl) return;
    setFailed(false);
    let disposed = false;
    let instance: { destroy: () => void } | null = null;
    let native = false;
    const onNativeError = () => lost.current?.();

    void loadHls().then((Hls) => {
      if (disposed) return;
      if (Hls?.isSupported()) {
        const hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 90 });
        instance = hls;
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data?.fatal) return;
          // 只说「失效了、已切回音频」。**不带错误详情、不带地址**——
          // 这条地址是临时凭据，错误回显同样是泄露。
          lost.current?.();
        });
        hls.attachMedia(video);
        hls.loadSource(hlsUrl);
        return;
      }
      // Safari 原生认 m3u8。
      if (video.canPlayType("application/vnd.apple.mpegurl")) {
        native = true;
        video.src = hlsUrl;
        video.addEventListener("error", onNativeError, { once: true });
        return;
      }
      // 既没有 hls.js 也没有原生支持：画面这条路走不通，回到 MP3。
      setFailed(true);
      lost.current?.();
    });

    return () => {
      disposed = true;
      try {
        instance?.destroy();
      } catch {
        /* 已释放 */
      }
      if (native) {
        video.removeEventListener("error", onNativeError);
        video.removeAttribute("src");
        video.load();
      }
    };
  }, [hlsUrl]);

  /* ── 适配器：就绪之后才注册 ──────────────────────────────────────────
   *
   * 「就绪」= 元数据到手（readyState ≥ 1）。在那之前写 currentTime 是无效的：
   * 浏览器还不知道时长，赋值会被丢弃。老实现的 seekFromHash 正是靠
   * `loadedmetadata` 兜住这一点——但它前面那句 `if(!player.getAttribute('src'))return`
   * 把 B站/YouTube/抖音全挡在门外（审计 K1）。新版把「等就绪」留下、把「只认
   * 本地 src」去掉：谁就绪谁注册，深链由 TaskPlayer 在注册的那一刻补跳。
   */
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    let detach: (() => void) | null = null;

    const ready = () => {
      if (detach) return;
      detach = register({
        seek: (seconds) => {
          video.currentTime = Math.max(0, seconds);
          void video.play().catch(() => {
            /* 自动播放被浏览器拦下时，画面已经停在正确的那一帧 */
          });
          return true;
        },
        // 续播：只把播放头放回去，**不**起播。见 playback.tsx 的 restore 说明。
        restore: (seconds) => {
          video.currentTime = Math.max(0, seconds);
          return true;
        },
        toggle: () => {
          if (video.paused) void video.play().catch(() => {});
          else video.pause();
          return true;
        },
        nudge: (delta) => {
          const limit = Number.isFinite(video.duration) ? video.duration : Infinity;
          video.currentTime = Math.max(0, Math.min(limit, video.currentTime + delta));
          return true;
        },
        setRate: (rate) => {
          if (!Number.isFinite(rate) || rate <= 0) return false;
          video.playbackRate = rate;
          // 改速率会改变「每毫秒推进多少」，高亮插值必须立刻知道，
          // 否则要等下一次 timeupdate（最多 250ms）才对得上。
          publish();
          return true;
        },
        position: () => (Number.isFinite(video.currentTime) ? video.currentTime : null),
        duration: () => (Number.isFinite(video.duration) ? video.duration : null),
      });
    };

    /**
     * 位置上报要**带上此刻的推进速率**：暂停时是 0，1.5 倍速时是 1.5。
     * 订阅者（transcript/useHighlight）靠它在两次 timeupdate 之间插值，
     * 把实测 166ms 的高亮量化滞后压到一帧；rate=0 让插值在暂停后立刻停住。
     */
    const publish = () => publishPosition(video.currentTime, video.paused ? 0 : video.playbackRate);
    if (video.readyState >= 1) ready();
    video.addEventListener("loadedmetadata", ready);
    video.addEventListener("timeupdate", publish);
    // play/pause/ratechange/seeked 各补一次：只靠 timeupdate 的话，
    // 「按下暂停」到「插值停住」之间会有最多 250ms 的空窗，高亮会多爬一小段。
    video.addEventListener("play", publish);
    video.addEventListener("pause", publish);
    video.addEventListener("ratechange", publish);
    video.addEventListener("seeked", publish);
    return () => {
      video.removeEventListener("loadedmetadata", ready);
      video.removeEventListener("timeupdate", publish);
      video.removeEventListener("play", publish);
      video.removeEventListener("pause", publish);
      video.removeEventListener("ratechange", publish);
      video.removeEventListener("seeked", publish);
      detach?.();
    };
  }, [register, publishPosition]);

  return (
    <div className={styles.surface} data-audio={audioTitle ? "true" : undefined}>
      <video
        ref={ref}
        className={styles.video}
        controls
        preload="metadata"
        playsInline
        /* tabIndex=-1：把 <video> 从 Tab 序列里拿掉。
           它自己的方向键步长由浏览器定（实测 Chrome 7.2 秒），与这一页
           承诺的 5 秒不一致；快捷键现在统一由 player/shortcuts.ts 接管
           （那里也把 VIDEO 从「自己吃键」的名单里去掉了），Tab 走到这里
           只会给用户一个「看起来能操作、但语义不一样」的落点。
           鼠标点画面仍然可以聚焦并使用原生控件条，那条路一个像素都没动。 */
        tabIndex={-1}
        {...(taskId ? { src: mediaUrl(taskId) } : {})}
      />
      {audioTitle ? (
        <div className={styles.audioCover} aria-hidden="true">
          <span className={styles.audioBadge}>音频</span>
          <p className={styles.audioTitle}>{audioTitle}</p>
          <p className={styles.audioNote}>这条任务只有音轨。点转录里的时间戳可以直接跳。</p>
        </div>
      ) : null}
      {failed ? (
        <p className={styles.surfaceNote} role="status">
          画面组件没能加载，已切回已保存的音频。
        </p>
      ) : null}
    </div>
  );
}
