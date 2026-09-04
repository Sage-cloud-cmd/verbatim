/**
 * 时间跳转契约 —— 详情页**唯一**的「跳到某一刻」入口。
 *
 * 审计发现老实现有 7 个跳转入口（段落时间戳、句子、字幕行、章节卡、笔记内
 * `[mm:ss]`、导图卡片、导图详情浮层），每个都自己拿 `#player` 改 currentTime，
 * 而且四套完全不同的外观（胶囊 / 裸文字 / 带边框链接 / 等宽无边框）。
 * 同一个动作长成四个样子，用户学不会，改一处也改不动全部。
 *
 * 新版把它收成两样东西，后续批次一律复用、不得另起：
 *
 *   1. 行为：`usePlayback().seek(seconds, index?)`
 *      —— 本文件。谁都不许直接碰播放器元素。
 *   2. 外观：`<Timestamp seconds index />`
 *      —— Timestamp.tsx。所有 7 个入口共用同一个组件。
 *
 * 播放器本身由 T2 实现。T2 只需要在挂载时 `attach(adapter)`：
 *
 *     const { attach } = usePlayback();
 *     useEffect(() => attach({ seek: (s) => { video.currentTime = s; return true; } }), [attach]);
 *
 * 没有 adapter（T1 现在的状态，或零存储任务播放器加载失败）时，seek 会退回
 * `originLink`：在原站打开并定位。这正是老实现 K1 缺陷的场景——
 * `seekFromHash` 里 `if(!player.getAttribute('src'))return;` 让 B站/YouTube/抖音
 * 任务的 `#t=` 深链**静默失效**，而从工作台搜索结果点时间点跳过来走的就是这条路。
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useToast } from "../components/Toast";

/** T2 的播放器实现这个接口。返回 false = 此刻跳不了（还没就绪 / 平台不支持）。 */
export interface PlayerAdapter {
  seek: (seconds: number) => boolean;
}

export interface PlaybackApi {
  /**
   * 跳到视频的第 `seconds` 秒。
   *
   * @param seconds 目标时间（秒）。负数会被夹到 0。
   * @param index   可选：对应的转录片段下标。传了就立刻更新高亮，
   *                不必等播放器的 timeupdate（约 4Hz）追上来，
   *                否则点一句话到高亮之间有最多 250ms 的空窗。
   */
  seek: (seconds: number, index?: number) => void;
  /** 当前高亮的片段下标，-1 = 未知。播放跟随（T2）与点击（T3）共同写它。 */
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  /** 播放器已就绪，能真的跳。false 时 seek 会走原站回落。 */
  canSeek: boolean;
  /** T2 在播放器挂载时调用，返回卸载函数。 */
  attach: (adapter: PlayerAdapter | null) => () => void;
}

const PlaybackContext = createContext<PlaybackApi | null>(null);

export function usePlayback(): PlaybackApi {
  const api = useContext(PlaybackContext);
  if (!api) throw new Error("usePlayback 必须在 <PlaybackProvider> 内使用");
  return api;
}

/**
 * 原站深链：在没有本地媒体、也没有页内播放器时，把用户送到原站的那一刻。
 *
 * 纯函数，因此可以在 T2 接手播放器之后继续复用，不需要第二份实现。
 * 只处理服务端确实会产生的三种带时间参数的来源；其他来源返回 null，
 * 由调用方决定怎么解释（不要伪造一个「看起来能跳」的链接）。
 */
export function originLink(
  sourceType: string | null | undefined,
  source: string | null | undefined,
  seconds: number,
): string | null {
  if (!source) return null;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return null;
  }
  const whole = Math.max(0, Math.floor(seconds));
  if (sourceType === "bilibili") {
    url.searchParams.set("t", String(whole));
    return url.toString();
  }
  if (sourceType === "youtube") {
    url.searchParams.set("t", `${whole}s`);
    return url.toString();
  }
  if (sourceType === "douyin") {
    // 抖音没有公开的定位参数，只能打开视频本身，所以不谎称能定位。
    return url.toString();
  }
  return null;
}

export interface PlaybackProviderProps {
  /** 无播放器时的原站回落。返回 null 表示这条任务没有可跳转的原站地址。 */
  resolveOriginLink: (seconds: number) => string | null;
  children: ReactNode;
}

export function PlaybackProvider({ resolveOriginLink, children }: PlaybackProviderProps) {
  const toast = useToast();
  const adapter = useRef<PlayerAdapter | null>(null);
  const [canSeek, setCanSeek] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  // 回落链接每次都现算（source 可能随轮询更新），所以放 ref 而不是进依赖。
  const resolve = useRef(resolveOriginLink);
  resolve.current = resolveOriginLink;

  const attach = useCallback((next: PlayerAdapter | null) => {
    adapter.current = next;
    setCanSeek(Boolean(next));
    return () => {
      if (adapter.current === next) {
        adapter.current = null;
        setCanSeek(false);
      }
    };
  }, []);

  const seek = useCallback(
    (seconds: number, index?: number) => {
      const target = Math.max(0, Number(seconds) || 0);
      if (index !== undefined && index >= 0) setActiveIndex(index);
      if (adapter.current?.seek(target)) return;
      const link = resolve.current(target);
      if (link) {
        // 固定窗口名：连点不同时间点不会开出一堆标签页。
        window.open(link, "vt-origin", "noopener,noreferrer");
        return;
      }
      toast.info("这条任务还没有可跳转的播放器", "视频播放会在下一批上线；原站地址也不可用");
    },
    [toast],
  );

  const api = useMemo<PlaybackApi>(
    () => ({ seek, activeIndex, setActiveIndex, canSeek, attach }),
    [seek, activeIndex, canSeek, attach],
  );

  return <PlaybackContext.Provider value={api}>{children}</PlaybackContext.Provider>;
}

/**
 * 深链 `#t=NN`：从工作台搜索结果点一条命中跳过来时带的时间点。
 * 只解析，不跳转——跳不跳由调用方在任务加载完之后决定。
 */
export function readHashTime(hash: string = window.location.hash): number | null {
  const match = /^#t=(\d+(?:\.\d+)?)$/.exec(hash);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
