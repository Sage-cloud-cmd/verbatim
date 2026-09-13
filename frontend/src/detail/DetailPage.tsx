/**
 * 转录详情页（/tasks/:id）· T1 骨架。
 *
 * T1 交付：版面与分栏、契约层、偏好分区、任务加载与 3 秒轮询、骨架屏、
 * 顶栏的任务级操作（导出四格式 + 存入 Obsidian + 重命名 + 分享）。
 * T2 交付：五种来源的播放适配、播放器折叠、快捷键、深链 `#t=` 自动跳转
 *          （见 ../player/）。T3 转录正文与搜索、T4 AI 笔记（见 ../notes/）、
 *          T5 AI 问答（见 ../chat/）、T6 思维导图（见 ../mindmap/）已接入，
 *          右栏三个 tab 全部是真面板，页面上不再有跳回旧详情页的分支。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { useToast } from "../components/Toast";
import { ApiError } from "../api/client";
import { fetchMe, type CurrentUser } from "../api/session";
import { cx } from "../lib/cx";
import { ChatIcon, MindmapIcon, NoteIcon } from "../design/icons";
import { AskPanel } from "../chat/AskPanel";
import { MindmapPanel } from "../mindmap/MindmapPanel";
import { RetainedPanel } from "../notes/RetainedPanel";
import { useSummary } from "../notes/useSummary";
import { hasPersonalAIConfig } from "../api/ai";
import { NO_AI_NOTICE, readRightTab, rightTabKey } from "../notes/workspaceState";
import aiStyles from "../notes/workspace.module.css";
import { NotesPanel } from "../notes/NotesPanel";
import { collapsedNow, reduceCollapse, type CollapseAction } from "../player/collapse";
import { readRate, writeRate } from "../player/rate";
import { readHeight, writeHeight } from "../player/seam";
import { TaskPlayer } from "../player/TaskPlayer";
import { TranscriptPanel, type TranscriptView } from "../transcript/TranscriptPanel";
import { DetailTopBar } from "./DetailTopBar";
import { AsideSkeleton, Panel, PanelBody, PanelHead, PanelTabs } from "./Panels";
import { originLink, PlaybackProvider, readHashTime } from "./playback";
import { PARTITIONED_KEYS } from "./preferences";
import { patchTask, useDetailTask, useHealth, useRefreshOnVisible } from "./useDetailTask";
import { useDetailPreferences } from "./usePreferences";
import {
  clampPaneSize,
  PANE_DEFAULT,
  SINGLE_COLUMN_MAX_WIDTH,
  Workspace,
  type MobilePane,
} from "./Workspace";
import styles from "./detail.module.css";

/** `/tasks/<id>` 的最后一段。服务端已经做过归属校验，这里只负责取值。 */
function taskIdFromLocation(): string {
  const parts = window.location.pathname.split("/").filter(Boolean);
  return decodeURIComponent(parts[parts.length - 1] ?? "");
}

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
  const [rightTab, setRightTabState] = useState<string>("notes");
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [, refreshAI] = useState(0);
  const [followUp, setFollowUp] = useState<{ text: string; token: number } | null>(null);
  const [notesUnread, setNotesUnread] = useState(false);
  const mapHost = useRef<HTMLDivElement | null>(null);
  const setRightTab = useCallback((next: string) => {
    setRightTabState(readRightTab(next));
    if (next === "notes") setNotesUnread(false);
    if (!identityResolved) return;
    try { localStorage.setItem(rightTabKey(user?.id, taskId), readRightTab(next)); } catch { /* 存储不可用 */ }
  }, [identityResolved, user?.id, taskId]);
  useEffect(() => {
    if (!identityResolved) return;
    try { setRightTabState(readRightTab(localStorage.getItem(rightTabKey(user?.id, taskId)))); } catch { /* 默认笔记 */ }
  }, [identityResolved, user?.id, taskId]);
  const openAI = useCallback(() => setAiSettingsOpen(true), []);
  const askAbout = useCallback((text: string) => {
    setFollowUp((current) => ({ text: `请结合视频解释这一点：${text}`, token: (current?.token ?? 0) + 1 }));
    setRightTab("ask");
  }, [setRightTab]);
  const [mobilePane, setMobilePane] = useState<MobilePane>("transcript");

  const query = useDetailTask(taskId);
  const task = query.data;
  const health = useHealth();
  const summary = useSummary(task, user, openAI);
  const activeTabRef = useRef(rightTab);
  activeTabRef.current = rightTab;
  useEffect(() => {
    if (summary.completionVersion > 0 && activeTabRef.current !== "notes") setNotesUnread(true);
  }, [summary.completionVersion]);
  useEffect(() => {
    const refresh = () => { refreshAI((n) => n + 1); void health.refetch(); };
    window.addEventListener("pageshow", refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("pageshow", refresh); window.removeEventListener("storage", refresh); };
  }, [health.refetch]);
  const noAI = health.data?.shared_ai?.enabled === false && !hasPersonalAIConfig(user);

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
  /**
   * 折叠有两层：`preferredCollapsed` 是用户主动设置、会落盘的长期偏好；
   * `revealed` 是点时间戳跳转时的临时展开，只活在这一次页面会话里。
   * 分开的理由与作用域见 ../player/collapse.ts。
   */
  const preferredCollapsed = prefs.values[PARTITIONED_KEYS.playerCollapsed] === "1";
  const [revealed, setRevealed] = useState(false);
  const playerCollapsed = collapsedNow(preferredCollapsed, revealed);
  /** 画面高度上限（占左栏可视高度的百分比）。折叠与它是两件事，各存各的。 */
  const playerHeight = readHeight(prefs.values[PARTITIONED_KEYS.playerHeight]);
  const setPlayerHeight = useCallback(
    (percent: number) => prefs.set(PARTITIONED_KEYS.playerHeight, writeHeight(percent)),
    [prefs],
  );

  const applyCollapse = useCallback(
    (action: CollapseAction) => {
      const outcome = reduceCollapse(action);
      // persist 为 null 的动作(跳转顺带展开)一个字节都不许写进偏好。
      if (outcome.persist !== null) prefs.set(PARTITIONED_KEYS.playerCollapsed, outcome.persist);
      setRevealed(outcome.revealed);
    },
    [prefs],
  );

  /** 用户亲手在接缝上收起 / 展开画面：这是表态，写偏好。 */
  const setPlayerCollapsed = useCallback(
    (next: boolean) => applyCollapse({ type: "user-toggle", collapsed: next }),
    [applyCollapse],
  );
  /** 点时间戳跳转顺带露出画面：只在本次会话里展开，不改用户的长期习惯。 */
  const revealPlayer = useCallback(() => applyCollapse({ type: "seek-reveal" }), [applyCollapse]);
  /**
   * 从知识图跳时间：先恢复一个**能看见画面**的工作区，再让 seek 去跳。
   *
   * 旧详情页这一步叫 `revealVideoForTimestampJump`——知识图常常是全屏或
   * 单栏右侧在读，直接 seek 只会让音频在看不见的地方响。单栏下还要把可见的
   * 那一栏切回左侧（播放器住在那里）。
   */
  const revealForMindmap = useCallback(() => {
    revealPlayer();
    if (window.innerWidth <= SINGLE_COLUMN_MAX_WIDTH) setMobilePane("transcript");
  }, [revealPlayer]);
  const paneSize = clampPaneSize(Number(prefs.values[PARTITIONED_KEYS.leftPaneSize]) || PANE_DEFAULT);

  /**
   * 播放倍速（偏好键 vt-playback-rate，按账号分区）。
   * 值住在页面层、由 PlaybackProvider 转发给播放器适配器——转录面板头上那颗
   * 药丸和 `[` / `]` 改的因此是同一个数。
   */
  const playbackRate = readRate(prefs.values[PARTITIONED_KEYS.playbackRate]);
  const setPlaybackRate = useCallback(
    (next: number) => prefs.set(PARTITIONED_KEYS.playbackRate, writeRate(next)),
    [prefs],
  );

  /**
   * 跟随播放滚动的长期开关（偏好键 vt-transcript-follow）。
   * 与「让位」是两件事：让位是本次会话的临时状态，住在转录面板里。
   */
  const followPlayback = prefs.values[PARTITIONED_KEYS.followPlayback] !== "0";
  const setFollowPlayback = useCallback(
    (next: boolean) => prefs.set(PARTITIONED_KEYS.followPlayback, next ? "1" : "0"),
    [prefs],
  );

  /**
   * 翻译目标语言（T3b）。偏好键 `vt-translate-lang` 按账号分区，与旧详情页共享，
   * 所以它必须由持有 prefs 的页面层读写，不能让转录面板自己去碰 localStorage
   * ——两处各写各的就会出现新旧页面选的语言不一致。
   */
  const translateLang = prefs.values[PARTITIONED_KEYS.translateLang] || "zh";
  const setTranslateLang = useCallback(
    (code: string) => prefs.set(PARTITIONED_KEYS.translateLang, code),
    [prefs],
  );

  const setPaneSize = useCallback(
    (percent: number) => {
      // 保存拖动的精确落点：取整百分比会在松手后跳回最多半个百分点。
      prefs.set(PARTITIONED_KEYS.leftPaneSize, String(clampPaneSize(percent)));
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
    <PlaybackProvider
      resolveOriginLink={resolveOriginLink}
      rate={playbackRate}
      onRateChange={setPlaybackRate}
    >
      <div className={styles.page}>
        <DetailTopBar
          aiSettingsOpen={aiSettingsOpen}
          onAISettingsChange={(open) => { setAiSettingsOpen(open); refreshAI((n) => n + 1); void health.refetch(); }}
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
          onMobilePane={setMobilePane}
          left={
            <>
              <TaskPlayer
                task={task}
                loading={query.isPending}
                deepLink={deepLinkSeconds}
                collapsed={playerCollapsed}
                height={playerHeight}
                onCollapsedChange={setPlayerCollapsed}
                onHeightChange={setPlayerHeight}
                onReveal={revealPlayer}
              />
              {/* 面板头（tab + 计数 + 工具）由转录面板自己渲染：搜索态住在那里，
                  而搜索框要占的正是这一行。 */}
              <TranscriptPanel
                className={styles.transcriptPanel}
                task={task}
                loading={query.isPending}
                view={leftTab as TranscriptView}
                onView={setLeftTab}
                translateLang={translateLang}
                onTranslateLang={setTranslateLang}
                user={user}
                followEnabled={followPlayback}
                onFollowEnabled={setFollowPlayback}
              />
            </>
          }
          right={
            <Panel className={styles.asidePanel}>
              <PanelHead title="AI 工作区">
                <PanelTabs
                  label="AI 工作区"
                  options={RIGHT_TABS.map((tab) => tab.value === "notes" && notesUnread ? { ...tab, label: "AI 笔记 · 已完成" } : tab)}
                  value={rightTab}
                  onChange={setRightTab}
                />
              </PanelHead>
              {noAI ? <div className={aiStyles.notice} role="status" data-testid="ai-unavailable">
                {NO_AI_NOTICE} <Button size="sm" onClick={openAI}>去配置 AI</Button>
              </div> : null}
              {query.isPending || !task ? <PanelBody busy><AsideSkeleton /></PanelBody> : <>
                <RetainedPanel active={rightTab === "notes"} name="notes">
                  <PanelBody><NotesPanel task={task} summary={summary} active={rightTab === "notes"} onFollowUp={askAbout} /></PanelBody>
                </RetainedPanel>
                <RetainedPanel active={rightTab === "ask"} name="ask">
                  <PanelBody><AskPanel task={task} user={user} followUp={followUp} onOpenAI={openAI} active={rightTab === "ask"} /></PanelBody>
                </RetainedPanel>
                <RetainedPanel active={rightTab === "mindmap"} name="mindmap">
                  <div ref={mapHost} className={aiStyles.mapHost}>
                  <Button size="sm" onClick={() => {
                    const selected = mapHost.current?.querySelector('[data-node-id][data-selected="true"] h3')
                      ?? mapHost.current?.querySelector('[data-node-id] h3');
                    askAbout(selected?.textContent || task.title);
                  }}>追问这一点</Button>
                  <MindmapPanel active={rightTab === "mindmap"} task={task} onBeforeSeek={revealForMindmap} />
                  </div>
                </RetainedPanel>
              </>}

            </Panel>
          }
        />
      </div>
    </PlaybackProvider>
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
          <Button onClick={() => window.location.assign("/")}>回到工作台</Button>
        </div>
      </div>
    </div>
  );
}
