/**
 * 抖音页内播放。
 *
 * 抖音官方嵌入页没有公开的 IFrame API。我们自己的浏览器扩展在**那个官方
 * iframe 内部**建了一条最小控制桥（extension/douyin-player-bridge.js），
 * 用「随机 nonce + 父窗口来源 + 视频 id」三重校验后调用官方播放器实例的
 * seek。桥不读取媒体地址、不读 Cookie、不下载任何东西——它只转发一个秒数。
 *
 * 与老实现的一处**有意改动**：
 *   老实现无条件把 seek 交给桥，桥没就绪就等 1.8 秒再弹一条「请重载扩展」。
 *   新版改成「桥说了 ready 才注册适配器」。差别在没装/没重载扩展的用户身上：
 *   老版本点时间戳 → 等 1.8 秒 → 一条自己解决不了的错误提示；
 *   新版本点时间戳 → 立刻在抖音打开这条视频（seek 契约的原站回落）。
 *   后者是用户当下真正想要的结果，前者只是把失败讲清楚。
 *   桥就绪后行为与老实现完全一致（含 1.8 秒超时与那条重载提示）。
 */
import { useEffect, useRef } from "react";

import {
  DOUYIN_EMBED_HEIGHT,
  DOUYIN_EMBED_WIDTH,
  DOUYIN_PLAYER_BRIDGE,
  DOUYIN_PLAYER_ORIGIN,
  douyinEmbedUrl,
  douyinNonce,
} from "./sources";
import type { PlayerHost } from "./host";
import styles from "./player.module.css";

/** 桥的一次 seek 应答上限。超过就认为它不在了。 */
const SEEK_TIMEOUT_MS = 1800;
/** 嵌入页自己加载不出来的上限。 */
const LOAD_TIMEOUT_MS = 10_000;

export function DouyinSurface({ host, videoId }: { host: PlayerHost; videoId: string }) {
  const stage = useRef<HTMLDivElement | null>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const { register, fallback, notify } = host;
  const bail = useRef(fallback);
  bail.current = fallback;
  const say = useRef(notify);
  say.current = notify;

  useEffect(() => {
    const stageNode = stage.current;
    const frameNode = frame.current;
    if (!stageNode || !frameNode) return;

    const nonce = douyinNonce();
    frameNode.src = douyinEmbedUrl(videoId, nonce);

    let detach: (() => void) | null = null;
    let sequence = 0;
    const waiting = new Map<string, number>();

    const post = (type: string, extra: Record<string, unknown> = {}) => {
      const target = frameNode.contentWindow;
      if (!target || !frameNode.isConnected) return false;
      target.postMessage(
        { source: DOUYIN_PLAYER_BRIDGE, type, nonce, videoId, ...extra },
        DOUYIN_PLAYER_ORIGIN,
      );
      return true;
    };

    const onMessage = (event: MessageEvent) => {
      // 三重校验，逐条照搬老实现：必须来自这个 iframe、必须是抖音官方来源、
      // 必须带着本次挂载的 nonce 与视频 id。
      if (event.source !== frameNode.contentWindow) return;
      if (event.origin !== DOUYIN_PLAYER_ORIGIN) return;
      const message = event.data as
        | { source?: string; type?: string; nonce?: string; videoId?: string; requestId?: unknown; ok?: boolean }
        | null;
      if (!message || message.source !== DOUYIN_PLAYER_BRIDGE) return;
      if (message.nonce !== nonce || message.videoId !== videoId) return;

      if (message.type === "ready") {
        if (detach) return;
        // 桥就绪之前点时间戳会退回抖音站内定位，画面上那句提示说的就是这件事；
        // 这里把状态写到 DOM 上，让那句提示自己消失（见 player.module.css）。
        stageNode.dataset.bridge = "ready";
        detach = register({
          seek: (seconds) => {
            const requestId = `seek-${++sequence}`;
            const sent = post("seek", { requestId, seconds: Math.max(0, seconds) });
            if (!sent) return false;
            waiting.set(
              requestId,
              window.setTimeout(() => {
                waiting.delete(requestId);
                say.current(
                  "页内跳转桥没有应答。请在 chrome://extensions 重载扩展后刷新本页。",
                  "error",
                );
              }, SEEK_TIMEOUT_MS),
            );
            return true;
          },
          // 桥只转发 seek。没有 toggle/nudge —— 官方嵌入页的播放/暂停由它自己
          // 的控件负责，我们不去伪造一个「按下去可能没反应」的按钮。
        });
        return;
      }
      if (message.type === "seek-result" && typeof message.requestId === "string") {
        const timer = waiting.get(message.requestId);
        if (timer === undefined) return;
        window.clearTimeout(timer);
        waiting.delete(message.requestId);
        if (message.ok !== true) {
          say.current("抖音播放器没有接受这次跳转，可稍后再试。", "error");
        }
      }
    };
    window.addEventListener("message", onMessage);

    // 官方嵌入页在窄容器里仍按 1280px 桌面画布渲染，必须等比缩放，
    // 否则只露出左上角。
    //
    // 缩放比取**宽高两个方向里更小的那个**：只按宽度算的话，一旦用户把画面
    // 高度拖矮（vt-player-height），1280×755 的画布就会从底板下缘溢出去，
    // 被 overflow:hidden 裁掉半截。取小的那一边保证画布整块装得下，
    // 剩下的那一边由 CSS 居中，两侧留黑边——与本地视频 object-fit:contain 一致。
    const sync = () => {
      if (!stageNode.isConnected) return;
      const width = stageNode.clientWidth;
      const height = stageNode.clientHeight;
      if (!width || !height) return;
      stageNode.style.setProperty(
        "--douyin-scale",
        String(Math.min(width / DOUYIN_EMBED_WIDTH, height / DOUYIN_EMBED_HEIGHT)),
      );
    };
    sync();
    const frameId = requestAnimationFrame(sync);
    const observer = new ResizeObserver(sync);
    observer.observe(stageNode);

    let loaded = false;
    const failed = () => {
      if (loaded || !frameNode.isConnected) return;
      bail.current();
    };
    const loadTimer = window.setTimeout(failed, LOAD_TIMEOUT_MS);
    const onLoad = () => {
      loaded = true;
      window.clearTimeout(loadTimer);
      stageNode.dataset.ready = "true";
      post("ping");
    };
    const onError = () => {
      window.clearTimeout(loadTimer);
      failed();
    };
    frameNode.addEventListener("load", onLoad, { once: true });
    frameNode.addEventListener("error", onError, { once: true });

    return () => {
      window.removeEventListener("message", onMessage);
      frameNode.removeEventListener("load", onLoad);
      frameNode.removeEventListener("error", onError);
      window.clearTimeout(loadTimer);
      cancelAnimationFrame(frameId);
      observer.disconnect();
      for (const timer of waiting.values()) window.clearTimeout(timer);
      waiting.clear();
      delete stageNode.dataset.bridge;
      detach?.();
    };
  }, [videoId, register]);

  return (
    <div ref={stage} className={styles.douyinStage}>
      <iframe
        ref={frame}
        className={styles.douyinFrame}
        title="抖音播放器"
        width={DOUYIN_EMBED_WIDTH}
        height={DOUYIN_EMBED_HEIGHT}
        scrolling="no"
        loading="eager"
        referrerPolicy="no-referrer"
        // 同 BiliSurface：allow 已经涵盖全屏，再写 allowFullScreen 只会多一条警告。
        allow="autoplay; fullscreen; picture-in-picture"
      />
    </div>
  );
}
