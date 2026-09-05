/**
 * 播放器区域 —— 五种来源的调度、折叠、快捷键与深链补跳。
 *
 * 平台差异全部关在各自的 *Surface 组件里；这一层只做四件与平台无关的事：
 *
 *   1. **选形态**（choosePlayback）。形态指纹相同就不重建，
 *      否则 3 秒一次的任务轮询会把正在观看的画面重载掉。
 *   2. **高度与折叠**。画面高度由卡片下边缘那道接缝（PlayerSeam）连续调节，
 *      收起用高度动画而不是 display:none —— iframe 一旦被卸载，YouTube 播放器
 *      要重新起播，B 站要重新缓冲，用户展开后得到的是一个回到 0 秒的播放器。
 *      这条是老实现的正确决定，原样保留。
 *      跳转时的自动展开走 `onReveal`（临时、不落盘），接缝上的表态走
 *      `onCollapsedChange` / `onHeightChange`（落盘）。为什么必须分开见 ./collapse.ts。
 *   3. **快捷键**。空格 / ←→，带完整的输入焦点保护（见 shortcuts.ts）。
 *   4. **深链 `#t=` 补跳（审计 K1）**。播放器真正就绪的那一刻跳一次。
 *      老实现在这里有一句 `if(!player.getAttribute('src'))return;`，
 *      于是 B站 / YouTube / 抖音这些零存储任务的深链**静默失效**——
 *      而从工作台搜索结果点一条命中跳过来，走的正是这条路。
 *      新版的判据是「有没有一个能跳的适配器」，与「有没有本地 src」无关。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { useToast } from "../components/Toast";
import type { TaskDetail } from "../api/detail";
import { PlayIcon } from "../design/icons";
import { Panel } from "../detail/Panels";
import { Timestamp } from "../detail/Timestamp";
import { originLink, usePlayback, type PlayerAdapter } from "../detail/playback";
import { Skeleton } from "../components/Skeleton";
import { cx } from "../lib/cx";
import { BiliSurface } from "./BiliSurface";
import { DouyinSurface } from "./DouyinSurface";
import { MediaSurface } from "./MediaSurface";
import { PlayerSeam } from "./PlayerSeam";
import { XiaoeBar } from "./XiaoeBar";
import { YouTubeSurface } from "./YouTubeSurface";
import type { PlayerHost } from "./host";
import { usePlayerShortcuts } from "./shortcuts";
import { clampHeight, shouldCollapse } from "./seam";
import { choosePlayback, isAudioOnly, originButtonLabel } from "./sources";
import { useXiaoePlayback } from "./useXiaoePlayback";
import styles from "./player.module.css";

/**
 * StrictMode 在开发模式下会「挂载 → 卸载 → 再挂载」，播放器因此会注册两次。
 * 深链只该跳一次，但如果第二次注册发生在极短的时间内，那是同一次进入页面，
 * 应当补跳（否则开发模式下深链看起来是坏的）。生产构建不会走到这里。
 */
const REMOUNT_WINDOW_MS = 1000;

export interface TaskPlayerProps {
  task: TaskDetail | undefined;
  loading: boolean;
  /** 地址里的 `#t=NN`。没有就是 null。 */
  deepLink: number | null;
  /** 此刻画面是不是收着的（= 持久化偏好 − 本次会话的临时展开）。 */
  collapsed: boolean;
  /** 画面高度上限，占左栏可视高度的百分比（偏好键 vt-player-height）。 */
  height: number;
  /** 用户亲手拖了接缝或按了折叠。这是表态，调用方会写持久化偏好。 */
  onCollapsedChange: (next: boolean) => void;
  /** 拖完接缝后的新高度。调用方写 vt-player-height。 */
  onHeightChange: (percent: number) => void;
  /** 跳转顺带露出画面。**只临时展开，调用方不会写偏好**——见 ./collapse.ts。 */
  onReveal: () => void;
}

export function TaskPlayer({
  task,
  loading,
  deepLink,
  collapsed,
  height,
  onCollapsedChange,
  onHeightChange,
  onReveal,
}: TaskPlayerProps) {
  const toast = useToast();
  const { attach, publishPosition, canSeek, canControl } = usePlayback();
  const [bailedKey, setBailedKey] = useState<string | null>(null);

  /* ── 画面高度 ──────────────────────────────────────────────────────────
   *
   * 高度上限是「左栏可视高度的百分之几」，落到 CSS 上必须是一个**像素**值：
   * `.stage` 有 aspect-ratio，用百分比的 max-height 会去问它的包含块要高度，
   * 而那条链路上没有一个确定的高度可问。
   *
   * 换算方式在 `1cqh`（给左栏加 container-type: size）和「ResizeObserver 量一次
   * 写一个 px 自定义属性」之间选了后者，理由是 size 容器化会**关掉内容对尺寸的
   * 贡献**：≤820px 单栏时左栏是 `height:auto`、由内容撑开的，加上 size 容器化
   * 会直接塌成 0。而 ResizeObserver 这一条在两种布局下都成立，并且拖左右分栏
   * （只改宽度）与缩放窗口（改高度）都会如实回调。
   */
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const [paneHeight, setPaneHeight] = useState(0);
  /** 拖拽中的即时高度。不进偏好，松手才落盘。 */
  const [dragHeight, setDragHeight] = useState<number | null>(null);

  useEffect(() => {
    const pane = wrapRef.current?.closest<HTMLElement>('[data-pane-role="transcript"]') ?? null;
    paneRef.current = pane;
    if (!pane) return;
    const sync = () => setPaneHeight(pane.clientHeight);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  const shownHeight = dragHeight ?? clampHeight(height);
  // 拖到收起区间时画面立刻收起，松手前就看得到结果，不必猜。
  const shownCollapsed = dragHeight === null ? collapsed : shouldCollapse(dragHeight);

  const notify = useCallback(
    (message: string, kind: "info" | "error" = "info") => {
      if (kind === "error") toast.error(message);
      else toast.info(message);
    },
    [toast],
  );

  const xiaoe = useXiaoePlayback(
    task?.id ?? "",
    task?.source_type,
    task?.source,
    useCallback((message: string) => toast.error(message), [toast]),
  );

  const choice = useMemo(
    () =>
      task
        ? choosePlayback(task, xiaoe.videoUrl, xiaoe.generation)
        : { kind: "origin" as const, key: "origin:" },
    [task, xiaoe.videoUrl, xiaoe.generation],
  );

  /* ── 适配器接线 ────────────────────────────────────────────────────── */

  const adapter = useRef<PlayerAdapter | null>(null);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  const reveal = useRef(onReveal);
  reveal.current = onReveal;
  const pendingDeepLink = useRef(deepLink);
  const applied = useRef<{ key: string; at: number } | null>(null);

  const register = useCallback<PlayerHost["register"]>(
    (next) => {
      // 包一层，把「跳转前先把画面露出来」收在一处：折叠状态下跳过去，
      // 用户只会听见声音，看不到画面。老实现只在思维导图那一条路径上做了
      // 这件事（revealVideoForTimestampJump），其余入口漏了。
      //
      // 这里走的是 onReveal 而不是 onCollapsedChange(false)：跳转是临时行为，
      // 展开画面是为了这一次看得见，不代表用户改了「收起播放器只看文字稿」的
      // 长期习惯。写偏好只能由控制条上那颗按钮触发。
      const wrapped: PlayerAdapter = {
        seek: (seconds) => {
          const ok = next.seek(seconds);
          if (ok && collapsedRef.current) reveal.current();
          return ok;
        },
        ...(next.toggle ? { toggle: next.toggle } : {}),
        ...(next.nudge ? { nudge: next.nudge } : {}),
      };
      adapter.current = wrapped;
      const detach = attach(wrapped);

      // ── 深链补跳（K1）──────────────────────────────────────────────
      const target = pendingDeepLink.current;
      const previous = applied.current;
      const remount =
        previous?.key === choice.key && performance.now() - previous.at < REMOUNT_WINDOW_MS;
      if (target !== null && (previous?.key !== choice.key || remount)) {
        applied.current = { key: choice.key, at: performance.now() };
        wrapped.seek(target);
      }

      return () => {
        if (adapter.current === wrapped) adapter.current = null;
        detach();
      };
    },
    [attach, choice.key],
  );

  const fallback = useCallback(() => setBailedKey(choice.key), [choice.key]);

  const host = useMemo<PlayerHost>(
    () => ({ register, publishPosition, fallback, notify }),
    [register, publishPosition, fallback, notify],
  );

  usePlayerShortcuts({
    enabled: canControl,
    toggle: useCallback(() => adapter.current?.toggle?.() ?? false, []),
    nudge: useCallback((delta: number) => adapter.current?.nudge?.(delta) ?? false, []),
  });

  /** 小鹅通的临时流失效：丢掉画面、切回 MP3，并说清楚怎么恢复（不提地址）。 */
  const onStreamLost = useCallback(() => {
    xiaoe.dropPlayback();
    toast.error("临时视频画面已失效", "已切回已保存的音频。点「恢复视频画面」可重新取回。");
  }, [xiaoe, toast]);

  /* ── 画面 ──────────────────────────────────────────────────────────── */

  const bailed = bailedKey === choice.key;
  const origin = task ? originLink(task.source_type, task.source, deepLink ?? 0) : null;
  // 页内放不了时，「去原站看」应当落在用户点进来的那一刻，而不是从头开始。
  const originHome = (deepLink !== null ? origin : null) ?? task?.source ?? null;

  let surface: ReactNode;
  if (loading || !task) {
    surface = <Skeleton shape="block" width="100%" height="100%" />;
  } else if (bailed) {
    surface = <OriginCard sourceType={task.source_type} href={originHome} bailed />;
  } else if (choice.kind === "xiaoe-hls") {
    surface = (
      <MediaSurface
        key={choice.key}
        host={host}
        hlsUrl={xiaoe.videoUrl}
        onStreamLost={onStreamLost}
      />
    );
  } else if (choice.kind === "local") {
    surface = (
      <MediaSurface
        key={choice.key}
        host={host}
        taskId={task.id}
        {...(isAudioOnly(task) ? { audioTitle: task.title || "音频" } : {})}
      />
    );
  } else if (choice.kind === "bilibili" && choice.videoId) {
    surface = <BiliSurface key={choice.key} host={host} bvid={choice.videoId} />;
  } else if (choice.kind === "youtube" && choice.videoId) {
    surface = <YouTubeSurface key={choice.key} host={host} videoId={choice.videoId} />;
  } else if (choice.kind === "douyin" && choice.videoId) {
    surface = <DouyinSurface key={choice.key} host={host} videoId={choice.videoId} />;
  } else {
    surface = <OriginCard sourceType={task.source_type} href={originHome} />;
  }

  return (
    <Panel className={styles.panel}>
      <div
        ref={wrapRef}
        className={styles.stageWrap}
        data-collapsed={shownCollapsed ? "true" : undefined}
        data-dragging={dragHeight === null ? undefined : "true"}
        style={
          paneHeight
            ? ({ "--player-cap": `${Math.round((paneHeight * shownHeight) / 100)}px` } as CSSProperties)
            : undefined
        }
      >
        <div
          className={cx(styles.stage, choice.kind === "douyin" && !bailed && styles.stagePortrait)}
          aria-busy={loading || undefined}
          // 收起时里面的控件不该还能被 Tab 走到——它们此刻是看不见的。
          // 用 inert 而不是 display:none：iframe 留在文档里，播放不中断。
          inert={shownCollapsed}
        >
          {surface}
        </div>
      </div>

      {/* 深链指示只在地址真的带了 `#t=` 时出现，平时一个像素都不占。 */}
      {deepLink !== null && !loading ? (
        <div className={styles.deepLink}>
          <span className={styles.deepLinkLabel}>链接指向</span>
          <Timestamp seconds={deepLink} />
          <span className={styles.deepLinkHint}>
            {canSeek ? "已跳到这一刻" : origin ? "点它在原站定位" : "这条任务无法定位"}
          </span>
        </div>
      ) : null}

      {task?.source_type === "xiaoe" ? <XiaoeBar playback={xiaoe} /> : null}

      <PlayerSeam
        collapsed={shownCollapsed}
        height={shownHeight}
        paneRef={paneRef}
        onPreview={setDragHeight}
        onCommit={(percent, next) => {
          onHeightChange(percent);
          if (next !== collapsed) onCollapsedChange(next);
        }}
        onToggle={() => onCollapsedChange(!collapsed)}
      />
    </Panel>
  );
}

/** 无法页内播放时的卡片。不假装能播，直接给出去原站的那一条路。 */
function OriginCard({
  sourceType,
  href,
  bailed = false,
}: {
  sourceType: string;
  href: string | null;
  bailed?: boolean;
}) {
  return (
    <div className={styles.originCard}>
      <PlayIcon size={24} />
      <p className={styles.originTitle}>{href ? "视频在原站观看" : "没有可播放的媒体"}</p>
      <p className={styles.originDetail}>
        {bailed
          ? "官方播放器这次没能载入，可以前往原站继续观看。"
          : href
            ? "视频不存在本地。点转录里的时间戳，会在原站打开并定位到那一刻。"
            : "这条任务只保存了转录与 AI 内容，点时间戳没有可定位的去处。"}
      </p>
      {href ? (
        <a className={styles.originLink} href={href} target="vt-origin" rel="noreferrer">
          {originButtonLabel(sourceType)}
        </a>
      ) : null}
    </div>
  );
}
