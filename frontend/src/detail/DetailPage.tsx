/**
 * 转录详情页（/next/tasks/:id）· T1 骨架。
 *
 * 本批交付：版面与分栏、契约层、偏好分区、任务加载与 3 秒轮询、骨架屏、
 * 顶栏的任务级操作（导出四格式 + 存入 Obsidian + 重命名 + 分享）。
 * 播放器（T2）、转录正文与搜索（T3）、AI 笔记（T4）、AI 问答（T5）留占位。
 *
 * 思维导图按产品决策**延后**：入口保留，点了说明它仍在旧版详情页并跳过去。
 * 理由是它靠正则解析 AI 笔记的 Markdown 构树，笔记形态定稿前重建必然返工。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { useToast } from "../components/Toast";
import { ApiError } from "../api/client";
import { fetchMe, type CurrentUser } from "../api/session";
import type { TaskDetail } from "../api/detail";
import { cx } from "../lib/cx";
import {
  ChatIcon,
  MindmapIcon,
  NoteIcon,
  PlayIcon,
  TranscriptIcon,
} from "../design/icons";
import { DetailTopBar } from "./DetailTopBar";
import {
  AsideSkeleton,
  ComingSoon,
  Panel,
  PanelHead,
  PanelTabs,
  PlayerSkeleton,
  TranscriptSkeleton,
} from "./Panels";
import { originLink, PlaybackProvider, readHashTime } from "./playback";
import { PARTITIONED_KEYS } from "./preferences";
import { Timestamp } from "./Timestamp";
import { patchTask, useDetailTask, useHealth, useRefreshOnVisible } from "./useDetailTask";
import { useDetailPreferences } from "./usePreferences";
import { clampPaneSize, PANE_DEFAULT, Workspace, type MobilePane } from "./Workspace";
import styles from "./detail.module.css";

/** `/next/tasks/<id>` 的最后一段。服务端已经做过归属校验，这里只负责取值。 */
function taskIdFromLocation(): string {
  const parts = window.location.pathname.split("/").filter(Boolean);
  return decodeURIComponent(parts[parts.length - 1] ?? "");
}

const LEFT_TABS = [
  { value: "transcript", label: "转录" },
  { value: "subtitles", label: "字幕" },
  { value: "chapters", label: "章节" },
] as const;

const RIGHT_TABS = [
  { value: "notes", label: "AI 笔记", icon: <NoteIcon size={14} /> },
  { value: "ask", label: "问 AI", icon: <ChatIcon size={14} /> },
  { value: "mindmap", label: "思维导图", icon: <MindmapIcon size={14} /> },
] as const;

export function DetailPage() {
  const taskId = useMemo(taskIdFromLocation, []);
  const client = useQueryClient();
  const toast = useToast();

  const [user, setUser] = useState<CurrentUser | undefined>(undefined);
  const [identityResolved, setIdentityResolved] = useState(false);
  const [leftTab, setLeftTab] = useState<string>("transcript");
  const [rightTab, setRightTab] = useState<string>("notes");
  const [mobilePane, setMobilePane] = useState<MobilePane>("transcript");

  const query = useDetailTask(taskId);
  const task = query.data;
  const health = useHealth();
  useRefreshOnVisible(taskId);

  useEffect(() => {
    const controller = new AbortController();
    fetchMe(controller.signal)
      .then(setUser)
      .catch(() => {
        /* 拿不到身份不阻塞阅读；偏好会退化到按任务分区（见 preferences.ts）。 */
      })
      .finally(() => setIdentityResolved(true));
    return () => controller.abort();
  }, []);

  const prefs = useDetailPreferences(taskId, user?.id, identityResolved);
  const focusMode = prefs.values[PARTITIONED_KEYS.focusMode] === "1";
  const paneSize = clampPaneSize(Number(prefs.values[PARTITIONED_KEYS.leftPaneSize]) || PANE_DEFAULT);

  const setPaneSize = useCallback(
    (percent: number) => {
      prefs.set(PARTITIONED_KEYS.leftPaneSize, String(Math.round(clampPaneSize(percent))));
    },
    [prefs],
  );

  const toggleFocus = useCallback(() => {
    const next = !focusMode;
    prefs.set(PARTITIONED_KEYS.focusMode, next ? "1" : "0");
    // 专注模式把左栏收掉，单栏下必须同时把可见的那一栏切到 AI，否则屏幕上什么都没有。
    if (next) setMobilePane("aside");
  }, [focusMode, prefs]);

  /** 播放器缺席时的回落：在原站打开并定位。T2 接上真实播放器后这条自动让位。 */
  const resolveOriginLink = useCallback(
    (seconds: number) => originLink(task?.source_type, task?.source, seconds),
    [task?.source_type, task?.source],
  );

  const onRenamed = useCallback(
    (result: { title: string; title_revision: number; updated_at: string }) => {
      // 乐观锁字段必须写回本地 state，否则下一次改名必然 409。
      patchTask(client, taskId, {
        title: result.title,
        title_revision: result.title_revision,
        title_user_edited: true,
        updated_at: result.updated_at,
      });
    },
    [client, taskId],
  );

  // 会话在阅读过程中过期：不要直接跳走把用户正在看的内容抹掉，说清楚再让他决定。
  const sessionExpired =
    query.error instanceof ApiError && query.error.status === 401 && Boolean(task);
  useEffect(() => {
    if (sessionExpired) {
      toast.error("登录已过期", "页面上的内容还是刚才那一份，重新登录后可以继续");
    }
  }, [sessionExpired, toast]);

  const deepLinkSeconds = useMemo(() => readHashTime(), []);

  if (!taskId) {
    return <FatalCard message="地址里缺少任务编号" />;
  }
  if (query.error && !task) {
    const message = query.error instanceof Error ? query.error.message : "任务加载失败";
    return <FatalCard message={message} onRetry={() => void query.refetch()} />;
  }

  return (
    <PlaybackProvider resolveOriginLink={resolveOriginLink}>
      <div className={styles.page}>
        <DetailTopBar
          task={task}
          loading={query.isPending}
          user={user}
          obsidianReady={Boolean(health.data?.capabilities?.obsidian_configured)}
          focusMode={focusMode}
          onToggleFocus={toggleFocus}
          mobilePane={mobilePane}
          onMobilePane={setMobilePane}
          onRenamed={onRenamed}
        />

        <Workspace
          paneSize={paneSize}
          onPaneSize={setPaneSize}
          focusMode={focusMode}
          mobilePane={mobilePane}
          left={
            <>
              <PlayerRegion task={task} loading={query.isPending} deepLink={deepLinkSeconds} />
              <Panel className={styles.transcriptPanel}>
                <PanelHead title="转录" icon={<TranscriptIcon size={15} />}>
                  <PanelTabs
                    label="转录视图"
                    options={LEFT_TABS}
                    value={leftTab}
                    onChange={setLeftTab}
                  />
                </PanelHead>
                <div className={styles.panelBody} aria-busy={query.isPending || undefined}>
                  {query.isPending ? (
                    <TranscriptSkeleton />
                  ) : (
                    <ComingSoon
                      title="转录正文、逐句跳转、搜索与翻译"
                      detail="这一块包含阅读分段、播放跟随高亮、双击编辑片段、⌘F 页内搜索、智能分段与整篇翻译。它是本次重建里体量最大的一块，单独作为下一批交付。"
                      legacyHref={task ? `/tasks/${task.id}` : null}
                      lines={5}
                    />
                  )}
                </div>
              </Panel>
            </>
          }
          right={
            <Panel className={styles.asidePanel}>
              <PanelHead title="AI 工作区">
                <PanelTabs
                  label="AI 工作区"
                  options={RIGHT_TABS}
                  value={rightTab}
                  onChange={(next) => {
                    if (next === "mindmap") {
                      // 产品决策：思维导图延后重建（它靠正则解析笔记 Markdown 构树，
                      // 笔记形态定稿前做等于返工）。入口保留，去向说清楚。
                      toast.info("思维导图仍在旧版详情页", "已为你打开旧版页面，功能完全可用");
                      window.setTimeout(() => {
                        window.location.assign(`/tasks/${taskId}`);
                      }, 700);
                      return;
                    }
                    setRightTab(next);
                  }}
                />
              </PanelHead>
              <div className={styles.panelBody} aria-busy={query.isPending || undefined}>
                {query.isPending ? (
                  <AsideSkeleton />
                ) : rightTab === "notes" ? (
                  <ComingSoon
                    title="AI 笔记与章节"
                    detail="包含总结模板、长视频的后台生成与进度、失败重试、笔记编辑，以及笔记里 [mm:ss] 时间戳的一键跳转。"
                    legacyHref={task ? `/tasks/${task.id}` : null}
                  />
                ) : (
                  <ComingSoon
                    title="向 AI 提问"
                    detail="包含多轮对话、开场推荐问题、追问建议、对话线程的切换与导出，以及基于当前字幕版本的只读保护。"
                    legacyHref={task ? `/tasks/${task.id}` : null}
                  />
                )}
              </div>
            </Panel>
          }
        />
      </div>
    </PlaybackProvider>
  );
}

/**
 * 播放器区域（T2 实现）。
 *
 * T1 在这里做两件真事：把版面高度占准，以及接住深链 `#t=`。
 * 老实现的 `seekFromHash` 有一句 `if(!player.getAttribute('src'))return;`，
 * 于是 B站 / YouTube / 抖音这类零存储任务的深链**静默失效**（审计 K1），
 * 而从工作台搜索结果点一条命中跳过来走的正是这条路。新版把深链变成一个
 * 明确可点的时间戳：播放器就绪就跳播放器，没就绪就去原站定位。
 */
function PlayerRegion({
  task,
  loading,
  deepLink,
}: {
  task: TaskDetail | undefined;
  loading: boolean;
  deepLink: number | null;
}) {
  return (
    <Panel className={styles.playerPanel}>
      <div className={styles.playerStage} aria-busy={loading || undefined}>
        {loading ? (
          <PlayerSkeleton />
        ) : (
          <div className={styles.playerPending}>
            <PlayIcon size={26} />
            <p className={styles.playerPendingTitle}>视频播放将在下一批接入</p>
            <p className={styles.playerPendingDetail}>
              本地媒体、B 站、YouTube、抖音与小鹅通五种来源各有一套播放适配，单独作为一批交付。
            </p>
          </div>
        )}
      </div>
      {deepLink !== null && !loading ? (
        <div className={styles.playerDeepLink}>
          <span className={styles.playerDeepLinkLabel}>链接指向</span>
          <Timestamp seconds={deepLink} />
          <span className={styles.playerDeepLinkHint}>
            {task && originLink(task.source_type, task.source, deepLink)
              ? "播放器就绪前，点它会在原站定位"
              : "播放器接入后，点它会跳到这一刻"}
          </span>
        </div>
      ) : null}
    </Panel>
  );
}

function FatalCard({ message, onRetry }: { message: string; onRetry?: (() => void) | undefined }) {
  return (
    <div className={cx(styles.page, styles.fatalPage)}>
      <div className={styles.fatal} role="alert">
        <h1 className={styles.fatalTitle}>打不开这个任务</h1>
        <p className={styles.fatalMessage}>{message}</p>
        <div className={styles.fatalActions}>
          {onRetry ? (
            <Button variant="primary" onClick={onRetry}>
              重试
            </Button>
          ) : null}
          <Button onClick={() => window.location.assign("/next")}>回到工作台</Button>
        </div>
      </div>
    </div>
  );
}
