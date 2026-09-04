/**
 * 播放器区域 —— 五种来源的调度、折叠、快捷键与深链补跳。
 *
 * 平台差异全部关在各自的 *Surface 组件里；这一层只做四件与平台无关的事：
 *
 *   1. **选形态**（choosePlayback）。形态指纹相同就不重建，
 *      否则 3 秒一次的任务轮询会把正在观看的画面重载掉。
 *   2. **折叠**。收起用高度动画而不是 display:none —— iframe 一旦被卸载，
 *      YouTube 播放器要重新起播，B 站要重新缓冲，用户展开后得到的是一个
 *      回到 0 秒的播放器。这条是老实现的正确决定，原样保留。
 *      跳转时的自动展开走 `onReveal`（临时、不落盘），控制条上的按钮走
 *      `onCollapsedChange`（表态、落盘）。为什么必须分开见 ./collapse.ts。
 *   3. **快捷键**。空格 / ←→，带完整的输入焦点保护（见 shortcuts.ts）。
 *   4. **深链 `#t=` 补跳（审计 K1）**。播放器真正就绪的那一刻跳一次。
 *      老实现在这里有一句 `if(!player.getAttribute('src'))return;`，
 *      于是 B站 / YouTube / 抖音这些零存储任务的深链**静默失效**——
 *      而从工作台搜索结果点一条命中跳过来，走的正是这条路。
 *      新版的判据是「有没有一个能跳的适配器」，与「有没有本地 src」无关。
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "../components/Button";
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
import { XiaoeBar } from "./XiaoeBar";
import { YouTubeSurface } from "./YouTubeSurface";
import type { PlayerHost } from "./host";
import { usePlayerShortcuts } from "./shortcuts";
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
  /** 用户亲手按了控制条上的按钮。这是表态，调用方会写持久化偏好。 */
  onCollapsedChange: (next: boolean) => void;
  /** 跳转顺带露出画面。**只临时展开，调用方不会写偏好**——见 ./collapse.ts。 */
  onReveal: () => void;
}

export function TaskPlayer({
  task,
  loading,
  deepLink,
  collapsed,
  onCollapsedChange,
  onReveal,
}: TaskPlayerProps) {
  const toast = useToast();
  const { attach, publishPosition, canSeek, canControl, canNudge } = usePlayback();
  const [bailedKey, setBailedKey] = useState<string | null>(null);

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
      <div className={styles.stageWrap} data-collapsed={collapsed ? "true" : undefined}>
        <div
          className={cx(styles.stage, choice.kind === "douyin" && !bailed && styles.stagePortrait)}
          aria-busy={loading || undefined}
          // 收起时里面的控件不该还能被 Tab 走到——它们此刻是看不见的。
          // 用 inert 而不是 display:none：iframe 留在文档里，播放不中断。
          inert={collapsed}
        >
          {surface}
        </div>
      </div>

      <div className={styles.bar}>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={collapsed}
          onClick={() => onCollapsedChange(!collapsed)}
        >
          {collapsed ? "展开视频" : "收起视频"}
        </Button>
        <p className={styles.barNote}>
          {playerNote({ canControl, canNudge, canSeek, kind: choice.kind, hasOrigin: Boolean(originHome) })}
        </p>
        {deepLink !== null && !loading ? (
          <div className={styles.deepLink}>
            <span className={styles.deepLinkLabel}>链接指向</span>
            <Timestamp seconds={deepLink} />
            <span className={styles.deepLinkHint}>
              {canSeek ? "已跳到这一刻" : origin ? "点它在原站定位" : "这条任务无法定位"}
            </span>
          </div>
        ) : null}
      </div>

      {task?.source_type === "xiaoe" ? <XiaoeBar playback={xiaoe} /> : null}
    </Panel>
  );
}

/** 控制条上那句话。说的是「此刻你能做什么」，不是平台名词。 */
function playerNote({
  canControl,
  canNudge,
  canSeek,
  kind,
  hasOrigin,
}: {
  canControl: boolean;
  canNudge: boolean;
  canSeek: boolean;
  kind: string;
  hasOrigin: boolean;
}): string {
  // 只承诺这个平台真的做得到的事。B 站读不到当前时间，所以它没有 ←/→；
  // 写上去用户按一下没反应，会以为整个页面的快捷键都坏了。
  if (canControl && canNudge) return "空格播放暂停，← → 快退快进 5 秒";
  if (canControl) return "空格播放暂停；跳转请点转录里的时间戳";
  if (canSeek && kind === "douyin") return "点时间戳可跳转；播放暂停用画面里的官方控件";
  if (canSeek) return "点转录里的时间戳可以跳到那一刻";
  if (kind === "douyin") return "页内跳转需要扩展的抖音播放桥；未就绪时点时间戳会去抖音定位";
  if (hasOrigin) return "这条任务没有页内播放器，点时间戳会在原站定位";
  // 既没有播放器也没有原站地址时，不要许诺一个不存在的去处。
  return "这条任务没有可播放的媒体，也没有可定位的原站地址";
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
            : "这条任务只保存了转录与 AI 内容。"}
      </p>
      {href ? (
        <a className={styles.originLink} href={href} target="vt-origin" rel="noreferrer">
          {originButtonLabel(sourceType)}
        </a>
      ) : null}
    </div>
  );
}
