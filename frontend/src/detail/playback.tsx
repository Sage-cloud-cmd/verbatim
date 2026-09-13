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
 * 播放器本身在 `src/player/` 实现（T2）。它在**真正能跳了**的那一刻
 * `attach(adapter)`：
 *
 *     const detach = attach({ seek: (s) => { video.currentTime = s; return true; } });
 *
 * 没有 adapter（播放器还没就绪，或这条任务根本没有页内播放器）时，seek 会退回
 * `originLink`：在原站打开并定位。这正是老实现 K1 缺陷的场景——
 * `seekFromHash` 里 `if(!player.getAttribute('src'))return;` 让 B站/YouTube/抖音
 * 任务的 `#t=` 深链**静默失效**，而从工作台搜索结果点时间点跳过来走的就是这条路。
 * 新版的判据是「有没有一个能跳的适配器」，与「有没有本地 src」无关。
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

/**
 * T2 的播放器实现这个接口。
 *
 * `seek` 是必选项，其余是**能力声明**：五种来源开放给我们的控制面并不一样，
 * 与其让每个调用方去 `if (sourceType === 'douyin')`，不如让适配器如实说出
 * 自己能做什么。少一个方法 = 这个平台做不到，界面据此决定要不要显示那个控件，
 * 而不是给一个按下去没反应的按钮。
 *
 *   本地媒体   seek / toggle / nudge / 位置上报（timeupdate，约 4Hz）
 *   YouTube    seek / toggle / nudge / 位置上报（IFrame API 无 timeupdate，500ms 轮询）
 *   B 站       seek / toggle（带 t= 重载 iframe），无 nudge、无位置上报
 *   抖音       seek（官方嵌入页 + 扩展的 nonce 校验桥），其余都没有
 *   小鹅通     恢复出画面后就是本地媒体那一套（HLS 挂在同一个 <video> 上）
 *
 * 返回 false = 此刻做不到（还没就绪 / 平台不支持）。`seek` 返回 false 时
 * PlaybackProvider 会退回原站定位。
 */
export interface PlayerAdapter {
  seek: (seconds: number) => boolean;
  /** 播放 / 暂停切换。空格键用它。 */
  toggle?: (() => boolean) | undefined;
  /** 相对快进快退（秒，可负）。←/→ 用它。 */
  nudge?: ((deltaSeconds: number) => boolean) | undefined;
  /**
   * 倍速。`[` / `]` 与面板头那颗 `1×` 药丸用它。
   * 没有这个方法 = 这个平台的倍速不归我们管（B 站 / 抖音的官方嵌入页），
   * 界面据此把药丸整个撤掉，而不是给一颗按了没反应的按钮。
   */
  setRate?: ((rate: number) => boolean) | undefined;
  /**
   * 跳过去但**不起播**。续播（「上次听到 07:00」）走这条路：
   * `seek` 会顺带 play()，那是「用户点了一句话」该有的行为，
   * 而「回到上次听到的地方」绝不该在用户还没表态时就开始出声。
   */
  restore?: ((seconds: number) => boolean) | undefined;
  /** 当前播放位置（秒）。进度记忆要在离开页面那一刻问它一次。 */
  position?: (() => number | null) | undefined;
  /** 媒体总时长（秒）。读不到就别实现——续播判据会退化成「只看秒数」。 */
  duration?: (() => number | null) | undefined;
}

/**
 * 播放位置订阅者。
 *
 * `rate` 是**此刻的实际推进速率**：暂停时必须是 0，1.5 倍速播放时是 1.5。
 * 订阅者（useHighlight）用它在两次上报之间做插值，把 timeupdate 的
 * 250ms 量化滞后压到一帧；rate=0 时插值自动停住，所以暂停之后高亮不会往前爬。
 */
export type PositionListener = (seconds: number, rate?: number) => void;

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
  /** 播放器开放了播放/暂停控制（本地媒体、YouTube、B 站有；抖音没有）。 */
  canControl: boolean;
  /**
   * 播放器开放了相对快进快退（本地媒体、YouTube 有；B 站没有——它读不到
   * 当前时间）。界面据此决定要不要承诺 ←/→，不要写一条按了没反应的提示。
   */
  canNudge: boolean;
  /** T2 在播放器挂载时调用，返回卸载函数。 */
  attach: (adapter: PlayerAdapter | null) => () => void;
  /**
   * 播放倍速。值住在页面的偏好里（vt-playback-rate，按账号分区），
   * 由 PlaybackProvider 转发给适配器——转录面板头上那颗药丸和播放器
   * 因此永远说的是同一个数。
   */
  rate: number;
  setRate: (rate: number) => void;
  /** 这个平台的倍速归不归我们管。false 时不要渲染倍速控件。 */
  canRate: boolean;

  /* ── 播放位置：T2 生产，T3 消费 ──────────────────────────────────────
   *
   * 这条通道**刻意不是 React state**。T3 的「播放跟随高亮」要在一条上千段的
   * 转录里跟着播放头走，而位置每秒会更新 4 次（本地媒体的 timeupdate）——
   * 若走 state，每秒 4 次整棵转录树重渲染，正是审计 H5 记的那条性能缺陷。
   * 所以位置用发布/订阅推给需要它的那一个组件，由它自己决定改哪一个 DOM 节点。
   */

  /** T2 的播放器每次知道新位置时调用。`rate` 见 PositionListener 的说明。 */
  publishPosition: (seconds: number, rate?: number) => void;
  /**
   * 订阅播放位置，返回退订函数。订阅那一刻若已有已知位置，会立即回调一次，
   * 订阅者不必空等到下一个 tick 才对齐高亮。
   */
  subscribePosition: (listener: PositionListener) => () => void;
  /** 最近一次已知位置；播放器没上报过（B 站 / 抖音）时是 null。 */
  getPosition: () => number | null;
  /** 媒体总时长；播放器给不出时是 null。续播判据（resume.ts）要用它。 */
  getDuration: () => number | null;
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
  /** 用户的倍速偏好（vt-playback-rate）。由页面层持有与落盘。 */
  rate: number;
  /** 用户改了倍速。页面层负责写偏好。 */
  onRateChange: (rate: number) => void;
  children: ReactNode;
}

export function PlaybackProvider({
  resolveOriginLink,
  rate,
  onRateChange,
  children,
}: PlaybackProviderProps) {
  const toast = useToast();
  const adapter = useRef<PlayerAdapter | null>(null);
  const [canSeek, setCanSeek] = useState(false);
  const [canControl, setCanControl] = useState(false);
  const [canNudge, setCanNudge] = useState(false);
  const [canRate, setCanRate] = useState(false);
  // 倍速值住在偏好里，但适配器换人时要立刻补一次——新播放器起播的默认速率
  // 永远是 1，不补就会出现「药丸写着 1.5×，声音是 1×」。
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const [activeIndex, setActiveIndex] = useState(-1);
  // 回落链接每次都现算（source 可能随轮询更新），所以放 ref 而不是进依赖。
  const resolve = useRef(resolveOriginLink);
  resolve.current = resolveOriginLink;

  const listeners = useRef(new Set<PositionListener>());
  const position = useRef<number | null>(null);

  const attach = useCallback((next: PlayerAdapter | null) => {
    adapter.current = next;
    setCanSeek(Boolean(next));
    setCanControl(Boolean(next?.toggle));
    setCanNudge(Boolean(next?.nudge));
    setCanRate(Boolean(next?.setRate));
    next?.setRate?.(rateRef.current);
    return () => {
      if (adapter.current === next) {
        adapter.current = null;
        setCanSeek(false);
        setCanControl(false);
        setCanNudge(false);
        setCanRate(false);
        // 播放器换了（小鹅通恢复画面、任务轮询换源）之后，上一个播放器的最后
        // 一个位置不再代表任何东西。留着它会让订阅者在新播放器起播前先跳一次
        // 到旧位置的高亮。
        position.current = null;
      }
    };
  }, []);

  const publishPosition = useCallback((seconds: number, rateNow = 0) => {
    const value = Number(seconds);
    if (!Number.isFinite(value)) return;
    position.current = Math.max(0, value);
    const speed = Number.isFinite(rateNow) && rateNow > 0 ? rateNow : 0;
    for (const listener of listeners.current) listener(position.current, speed);
  }, []);

  const subscribePosition = useCallback((listener: PositionListener) => {
    listeners.current.add(listener);
    // 立即回调用 rate=0：订阅那一刻我们只知道位置，不知道现在是不是在播，
    // 猜一个非零速率会让刚挂载的高亮先往前飘一段。下一次真正的上报会纠正它。
    if (position.current !== null) listener(position.current, 0);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const getPosition = useCallback(
    () => adapter.current?.position?.() ?? position.current,
    [],
  );
  const getDuration = useCallback(() => adapter.current?.duration?.() ?? null, []);

  const setRate = useCallback(
    (next: number) => {
      adapter.current?.setRate?.(next);
      onRateChange(next);
    },
    [onRateChange],
  );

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
      toast.info("这一刻跳不过去", "这条任务既没有可播放的媒体，也没有可定位的原站地址");
    },
    [toast],
  );

  const api = useMemo<PlaybackApi>(
    () => ({
      seek,
      activeIndex,
      setActiveIndex,
      canSeek,
      canControl,
      canNudge,
      attach,
      rate,
      setRate,
      canRate,
      publishPosition,
      subscribePosition,
      getPosition,
      getDuration,
    }),
    [
      seek,
      activeIndex,
      canSeek,
      canControl,
      canNudge,
      attach,
      rate,
      setRate,
      canRate,
      publishPosition,
      subscribePosition,
      getPosition,
      getDuration,
    ],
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
