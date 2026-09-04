/**
 * 小鹅通画面恢复 —— 页面与浏览器扩展之间的那条 postMessage 通道。
 *
 * 背景：小鹅通的视频是 DRM HLS，签名只活几个小时，而且只能在用户自己的
 * 浏览器会话里拿到。所以后端只保存 MP3 音轨（转录、笔记、章节都由它产出），
 * 画面靠扩展在用户点「恢复视频画面」时，重开一次课程页取回新签名。
 *
 * ⚠ 这条地址是**临时凭据**，项目规则明令它不得进入数据库、日志或任何文档。
 * 本文件因此遵守四条：
 *   1. 不 console.*（任何级别）
 *   2. 不写 localStorage —— 这里唯一落盘的是「静默恢复」这个布尔偏好
 *   3. 不把地址拼进 toast、aria-label、data-* 或任何会进 DOM 的字符串
 *   4. 收到的地址先过 trustedXiaoePlaybackUrl，不合格直接丢弃且不解释原因
 *      （解释「哪里不合格」等于把它回显出来）
 *
 * 协议与消息名逐字沿用 extension/xiaoe-workbench.js，改一个字就断。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { readGlobalPreference, writeGlobalPreference, GLOBAL_KEYS } from "../detail/preferences";
import { trustedXiaoePlaybackUrl, XIAOE_BRIDGE_SOURCE } from "./sources";

/** 扩展没装、没重载或没在这条任务上时不会有任何回音，给一个明确的收尾。 */
const REFRESH_TIMEOUT_MS = 70_000;

export interface XiaoePlayback {
  /** 已通过校验的临时画面地址；没有画面时是空串。**不要记录它**。 */
  videoUrl: string;
  /** 画面失效时刻（毫秒时间戳）；扩展没给就是 null。 */
  expiresAt: number | null;
  /** 画面代次：地址换一次 +1，播放器据此重挂。 */
  generation: number;
  refreshing: boolean;
  /** 「静默恢复」偏好：后台标签页取签名，不打断当前阅读。设备级，不分账号。 */
  silent: boolean;
  setSilent: (next: boolean) => void;
  requestRefresh: () => void;
  /** 播放失败（流已失效）时由播放器回调：丢掉这条地址，切回 MP3。 */
  dropPlayback: () => void;
}

export function useXiaoePlayback(
  taskId: string,
  sourceType: string | undefined,
  sourceUrl: string | null | undefined,
  onError: (message: string) => void,
): XiaoePlayback {
  const isXiaoe = sourceType === "xiaoe";
  const [videoUrl, setVideoUrl] = useState("");
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [generation, setGeneration] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [silent, setSilentState] = useState(
    () => readGlobalPreference(GLOBAL_KEYS.xiaoeSilentRefresh, "0") === "1",
  );
  const timer = useRef(0);
  // onError 每次渲染都是新函数，放 ref 免得反复重装监听器（重装期间的消息会丢）。
  const report = useRef(onError);
  report.current = onError;

  const setSilent = useCallback((next: boolean) => {
    setSilentState(next);
    writeGlobalPreference(GLOBAL_KEYS.xiaoeSilentRefresh, next ? "1" : "0");
  }, []);

  useEffect(() => {
    if (!isXiaoe || !taskId) return;

    const onMessage = (event: MessageEvent) => {
      // 三重来源校验：同一个 window、同源、约定的 source 标记，且任务 id 对得上。
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as
        | { source?: string; type?: string; taskId?: string; videoUrl?: unknown; expiresAt?: unknown; result?: { ok?: boolean; message?: string } }
        | null;
      if (!data || data.source !== XIAOE_BRIDGE_SOURCE || data.taskId !== taskId) return;

      if (data.type === "VT_XIAOE_PLAYBACK") {
        const trusted = trustedXiaoePlaybackUrl(data.videoUrl);
        if (!trusted) return; // 不合格就当没收到；不回显、不提示「哪里不合格」
        window.clearTimeout(timer.current);
        setRefreshing(false);
        setExpiresAt(Number(data.expiresAt || 0) || null);
        setVideoUrl((current) => {
          if (current !== trusted) setGeneration((n) => n + 1);
          return trusted;
        });
        return;
      }
      if (data.type === "VT_XIAOE_REFRESH_STARTED") {
        const result = data.result || {};
        if (!result.ok) {
          window.clearTimeout(timer.current);
          setRefreshing(false);
          report.current(result.message || "无法开始恢复画面");
        }
        return;
      }
      if (data.type === "VT_XIAOE_REFRESH_FAILED") {
        window.clearTimeout(timer.current);
        setRefreshing(false);
        report.current(data.result?.message || "画面恢复失败");
      }
    };

    window.addEventListener("message", onMessage);
    // 装好监听再问，否则扩展回得快的时候第一条消息会落空。
    window.postMessage(
      { source: XIAOE_BRIDGE_SOURCE, type: "VT_XIAOE_PLAYBACK_REQUEST", taskId },
      window.location.origin,
    );
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(timer.current);
    };
  }, [isXiaoe, taskId]);

  const requestRefresh = useCallback(() => {
    if (!isXiaoe || !taskId || refreshing) return;
    setRefreshing(true);
    window.postMessage(
      {
        source: XIAOE_BRIDGE_SOURCE,
        type: "VT_XIAOE_REFRESH_REQUEST",
        taskId,
        sourceUrl: sourceUrl || "",
        mode: silent ? "background" : "foreground",
      },
      window.location.origin,
    );
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setRefreshing(false);
      report.current("扩展没有响应。请在 chrome://extensions 重新加载扩展后重试。");
    }, REFRESH_TIMEOUT_MS);
  }, [isXiaoe, taskId, sourceUrl, silent, refreshing]);

  const dropPlayback = useCallback(() => {
    setVideoUrl("");
    setExpiresAt(null);
    setGeneration((n) => n + 1);
  }, []);

  return {
    videoUrl,
    expiresAt,
    generation,
    refreshing,
    silent,
    setSilent,
    requestRefresh,
    dropPlayback,
  };
}

/** 「10-08 21:30」这种给人读的失效时刻。只有时间，没有地址。 */
export function xiaoeExpiryLabel(at: number): string {
  const when = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
}
