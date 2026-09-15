/**
 * 工作台。
 *
 * 三块：顶栏 / 新建转录 / 任务列表。没有营销叙事、没有第二套导航、
 * 没有「首页 ↔ 所有文件」两个视图 —— 用户的工作对象（任务列表）就是这一屏的主角。
 *
 * 这一层还负责四件「跨组件才成立」的事，它们都是交互流畅度审计里量出来的：
 *   1. 提交与删除的**乐观更新**：界面先动，服务端随后校正（见 useTasks 的注释）。
 *   2. 删除的**撤销窗口**：确认之后行立刻消失，但 DELETE 推迟 5 秒才真的发；
 *      窗口内点「撤销」就当无事发生，页面卸载则用 keepalive 兜底发出去。
 *   3. **焦点的落点**：删除后落到下一行的「⋯」，改名取消后回到本行的「⋯」，
 *      都不许掉回 <body>。
 *   4. **状态写进地址**：筛选值进 `?status=`，刷新和分享都还在。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useToast } from "../components/Toast";
import { describeError } from "../hooks/useAsyncAction";
import {
  deleteTask,
  deleteTaskBeacon,
  isActive,
  renameTask,
  retryTask,
  type TaskSummary,
} from "../api/tasks";
import { fetchMe, type CurrentUser } from "../api/session";
import { AiSettingsDialog } from "../dialogs/AiSettingsDialog";
import { ExtensionDialog } from "../dialogs/ExtensionDialog";
import { PasteSubtitlesDialog } from "../dialogs/PasteSubtitlesDialog";
import { RecordDialog } from "../dialogs/RecordDialog";
import { StorageDialog } from "../dialogs/StorageDialog";
import { ClockIcon } from "../design/icons";
import { intakeBlockReason } from "./capacity";
import { Composer, type ComposerHandle } from "./Composer";
import { createDeleteQueue, UNDO_WINDOW_MS, type DeleteQueue } from "./deleteQueue";
import { DEFAULT_FILTER, filterSearch, parseFilter } from "./filterUrl";
import { mediaLimitsOf } from "./mediaDuration";
import { workbenchView } from "./optimisticView";
import { extractUrl } from "./platform";
import { SearchDialog } from "./SearchDialog";
import { Sprite } from "./Sprite";
import { groupOf, TaskList, type TaskFilter } from "./TaskList";
import { TopBar, type WorkbenchDialog } from "./TopBar";
import { useCompletionNotice, useNotifyOnFinish } from "./useCompletionNotice";
import { useExtensionBridge } from "./useExtensionBridge";
import {
  invalidateWorkbench,
  POLL_INTERVAL_MS,
  removeTaskFromCache,
  restoreTaskToCache,
  TASKS_KEY,
  useCapacity,
  useHealthGates,
  useRefreshOnVisible,
  useTaskList,
  type CreatedKind,
} from "./useTasks";
import styles from "./workbench.module.css";

/**
 * 首屏入场动画的总时长：400ms（--dur-slow）+ 最后一行的 stagger 延迟。
 * 过了这个窗口就把 data-enter 摘掉——动画已经跑完，摘的时候屏幕上什么都
 * 不会发生；留着它反而有风险：切筛选会改 `--i`，也就改了 animation-delay，
 * 而带 backwards 填充的动画被改延迟之后可能整批闪回不可见。
 */
const ENTER_WINDOW_MS = 900;
/** 「刚落下」与「就是这一条」两种标记的保留时长，与 CSS 里的动画等长。 */
const FRESH_WINDOW_MS = 800;

/**
 * `/extension` 那条分享链接（发给朋友装扩展用）会 302 到 `?dialog=extension`。
 *
 * 只认这一个值：query 来自地址栏，任何人都能改，白名单之外一律忽略——
 * 否则这就成了「拿链接就能替用户打开任意弹窗」的入口。
 */
function dialogFromQuery(search: string): WorkbenchDialog | null {
  return new URLSearchParams(search).get("dialog") === "extension" ? "extension" : null;
}

/** 焦点现在是不是在一个正在打字的地方。`/` 快捷键和页面级粘贴都要先问这一句。 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function WorkbenchPage() {
  const client = useQueryClient();
  const toast = useToast();
  // 筛选值的**初值来自地址栏**：刷新、从详情页按后退、别人发过来的链接，
  // 三条路径拿到的都该是同一份视图。
  const [filter, setFilter] = useState<TaskFilter>(() =>
    typeof window === "undefined" ? DEFAULT_FILTER : parseFilter(window.location.search),
  );
  const [searchOpen, setSearchOpen] = useState(false);
  /** 头像菜单里那五个弹窗。同一时刻只开一个：它们各自都是一屏完整的设置。 */
  const [dialog, setDialog] = useState<WorkbenchDialog | null>(() =>
    typeof window === "undefined" ? null : dialogFromQuery(window.location.search),
  );
  const [freshId, setFreshId] = useState<string | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [user, setUser] = useState<CurrentUser | undefined>(undefined);
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);
  const composerRef = useRef<ComposerHandle | null>(null);
  /** 头像菜单的触发按钮。五个低频弹窗都是由这个菜单里的 menuitem 打开的，
      但菜单关闭时 menuitem 已经卸载，Radix 在那个节点上无处还原焦点。 */
  const avatarTriggerRef = useRef<HTMLButtonElement | null>(null);

  // 顺序有讲究：先知道通知开着没有，任务列表才知道要不要在后台继续轮询——
  // 「完成时通知我」只在用户离开页面时推送，而默认的轮询恰好在那时停表。
  // 扩展的 postMessage 通道必须在**页面**上一直听着：扩展在 document_idle
  // 就发 VT_EXTENSION_PRESENT，那时「浏览器扩展」弹窗还没有被打开过。
  const extension = useExtensionBridge();

  const notice = useCompletionNotice();
  const notifying = notice.state === "on";
  const tasksQuery = useTaskList(notifying);
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(new Set());
  const [submittingTask, setSubmittingTask] = useState<TaskSummary | null>(null);
  // 待撤销的删除与正在提交的行是本地状态，不能被两秒轮询覆盖。
  const tasks = useMemo(
    () => workbenchView(tasksQuery.data, hiddenIds, submittingTask),
    [tasksQuery.data, hiddenIds, submittingTask],
  );
  const hasActive = Boolean(tasks?.some(isActive));
  const capacityQuery = useCapacity(hasActive);
  const healthQuery = useHealthGates();
  useRefreshOnVisible();
  // 完成通知挂在这一份任务列表上：轮询已经在跑，不需要第二条数据通道。
  useNotifyOnFinish(tasks, notifying);

  /* 入场 stagger 只播一次，而且只播给**首屏那一批**行。
     这里在渲染期间就把 id 冻下来，于是那几行从第一帧起就带着 data-enter；
     换成 effect 之后补属性的话，行会先以完整不透明画出来、再跳回透明重播一次。 */
  const enterIds = useRef<ReadonlySet<string> | null>(null);
  const enterStarted = useRef(false);
  const [enterDone, setEnterDone] = useState(false);
  if (enterIds.current === null && tasks) {
    enterIds.current = new Set(tasks.map((task) => task.id));
  }
  useEffect(() => {
    if (!tasks || enterStarted.current) return;
    enterStarted.current = true;
    const timer = window.setTimeout(() => setEnterDone(true), ENTER_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [tasks]);

  useEffect(() => {
    const controller = new AbortController();
    fetchMe(controller.signal)
      .then(setUser)
      .catch(() => {
        /* 顶栏拿不到用户信息不影响主流程，头像退化成占位。 */
      });
    return () => controller.abort();
  }, []);

  const refresh = useCallback(() => invalidateWorkbench(client), [client]);

  /* ── 筛选值 ↔ 地址栏 ─────────────────────────────────────────────────── */
  useEffect(() => {
    const search = filterSearch(window.location.search, filter);
    const next = `${window.location.pathname}${search}${window.location.hash}`;
    const now = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    // replaceState 而不是 pushState：筛选不是一次导航。压进历史栈之后，
    // 按后退会在四个筛选值之间来回跳，真正想回去的那一页要按四下。
    if (next !== now) window.history.replaceState(window.history.state, "", next);
  }, [filter]);

  useEffect(() => {
    // 用户按浏览器后退回到一个带 ?status= 的地址时，把筛选跟上。
    const onPopState = () => setFilter(parseFilter(window.location.search));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    // `?dialog=` 是一次性的入场指令，不是视图状态（`?status=` 才是），读完就抹掉。
    // 留着它有两个坏处：用户关掉弹窗后刷新会再弹一次；把地址复制给别人时，
    // 对方也会莫名其妙地被弹一个扩展安装窗。
    if (!dialogFromQuery(window.location.search)) return;
    const params = new URLSearchParams(window.location.search);
    params.delete("dialog");
    const search = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
    );
  }, []);

  /* ── 键盘与粘贴：不用先把手移回输入框 ─────────────────────────────────── */
  const dialogOpen = dialog !== null || searchOpen;
  const dialogOpenRef = useRef(dialogOpen);
  dialogOpenRef.current = dialogOpen;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      // 正在打字的时候 `/` 就是一个斜杠；弹窗开着的时候焦点属于弹窗。
      if (isTypingTarget(event.target) || dialogOpenRef.current) return;
      event.preventDefault();
      composerRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    // 从 B 站复制完链接切回来，最自然的动作就是直接按 Cmd+V ——
    // 原来那一下什么都不会发生，还得先用鼠标点一次输入框。
    const onPaste = (event: ClipboardEvent) => {
      if (isTypingTarget(event.target) || dialogOpenRef.current) return;
      const text = event.clipboardData?.getData("text") ?? "";
      // 只接管**看起来像链接**的粘贴：复制一段文字过来不该跳进输入框。
      if (!text.trim() || !extractUrl(text)) return;
      event.preventDefault();
      composerRef.current?.fill(text.trim());
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  // 弹窗只会被关掉，不会互相切换（切换走 setDialog）。
  const closeDialog = useCallback((open: boolean) => {
    if (open) return;
    setDialog(null);
    // 打开它的 menuitem 已经随菜单一起卸载了，Radix 在那个节点上无处还原
    // 焦点，Esc 关闭后 document.activeElement 会掉回 <body>。手动还给顶栏
    // 那颗头像触发按钮——与下面 SearchDialog 的 searchTriggerRef 同一个做法。
    requestAnimationFrame(() => avatarTriggerRef.current?.focus());
  }, []);

  const onCreated = useCallback(
    (taskId: string, kind: CreatedKind = "new") => {
      /* 提交之后不再无条件切回「全部」。用户刚刚把视图收到「失败」上是有
         意图的（他在处理失败的那几条），一次提交就把它掀掉，等于替他决定
         该看什么。只有**新任务确实不在当前筛选里**才切，而且说明为什么。 */
      const known = client
        .getQueryData<TaskSummary[]>(TASKS_KEY)
        ?.find((task) => task.id === taskId);
      // 拿不到就按新任务算：新建出来一定是 pending，落在「进行中」。
      const group = known ? groupOf(known) : "running";
      if (filter !== "all" && filter !== group) {
        setFilter("all");
        toast.info("已切回「全部」", "新任务不在你当前的筛选里");
      }

      if (kind === "duplicate") {
        // 重复提交：那一条本来就在列表里，滚过去 + 高亮，不演入场动画。
        setHighlightId(taskId);
        window.setTimeout(
          () => setHighlightId((current) => (current === taskId ? null : current)),
          FRESH_WINDOW_MS,
        );
      } else {
        setFreshId(taskId);
        // 「刚落下」的标记只保留一次动画时长，否则每次重渲染都会再播一遍。
        window.setTimeout(
          () => setFreshId((current) => (current === taskId ? null : current)),
          FRESH_WINDOW_MS,
        );
      }
      refresh();
    },
    [client, filter, refresh, toast],
  );

  const onRetry = useCallback(
    async (task: TaskSummary) => {
      await retryTask(task.id);
      refresh();
    },
    [refresh],
  );

  /* ── 删除：先消失，5 秒内可撤销 ───────────────────────────────────────── */
  // 队列的三个回调要用到 client / toast / refresh，但队列本身必须**只创建一次**
  // （重建等于把还欠着的删除丢掉）。所以回调从这个 ref 里现取。
  const revealTask = (task: TaskSummary) => {
    setHiddenIds((ids) => {
      const next = new Set(ids);
      next.delete(task.id);
      return next;
    });
    restoreTaskToCache(client, task);
  };
  const latest = useRef({ client, toast, refresh, revealTask });
  latest.current = { client, toast, refresh, revealTask };

  const queueRef = useRef<DeleteQueue<TaskSummary> | null>(null);
  if (queueRef.current === null) {
    queueRef.current = createDeleteQueue<TaskSummary>({
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (handle) => window.clearTimeout(handle),
      commit: (task, { keepalive }) => {
        if (keepalive) {
          // 页面正在卸载：普通 fetch 会随文档一起被取消。
          deleteTaskBeacon(task.id);
          return;
        }
        void deleteTask(task.id)
          .then(() => latest.current.refresh())
          .catch((error: unknown) => {
            // 服务端没删成，屏幕上却已经没有那一行了——必须放回去，
            // 否则用户以为删掉了，刷新之后它又出现。
            latest.current.revealTask(task);
            latest.current.toast.error("删除没有成功", describeError(error));
          });
      },
      restore: (task) => latest.current.revealTask(task),
    });
  }

  useEffect(() => {
    const queue = queueRef.current;
    if (!queue) return;
    // pagehide 覆盖关标签页、点外链、前进后退三种离开方式；unload 在
    // 移动端 Safari 上根本不触发，beforeunload 也不该用来发请求。
    const onPageHide = () => queue.flush();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      queue.flush();
    };
  }, []);

  /**
   * 删除一行之后焦点该落在哪。
   *
   * 顺序是「下一行 → 上一行 → 输入框」：删完一条接着删下一条是最常见的
   * 连续动作，焦点停在同一个位置（下一行的「⋯」）才接得上；删到最后一条
   * 时没有下一行，退回上一行；整张表被删空了就回到输入框——那时页面上
   * 唯一还能做的事就是新建一条。
   */
  const focusAfterDelete = useCallback((removedId: string) => {
    /* 位置从**行**上数，不从那颗「⋯」上数。
       被删的这一行此刻正停在「确认删除？」上，它的「⋯」已经被换成了确认
       按钮，于是它根本不在 [data-row-menu] 的序列里：findIndex 恒为 -1，
       焦点每次都掉进兜底分支（输入框），「删完接着删下一条」这条最常见的
       连续动作永远接不上。真实浏览器里量出来才看得见——两条路径都不报错，
       屏幕上也没有任何提示。 */
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-task-id]"));
    const at = rows.findIndex((node) => node.dataset["taskId"] === removedId);
    const target = at < 0 ? null : (rows[at + 1] ?? rows[at - 1] ?? null);
    const targetId = target?.dataset["taskId"] ?? null;
    // 两帧：第一帧 React 还没把被删的那一行摘掉，量到的邻居会是旧的。
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (targetId) {
          const node = document.querySelector<HTMLButtonElement>(
            `[data-row-menu="${CSS.escape(targetId)}"]`,
          );
          if (node) {
            node.focus();
            return;
          }
        }
        composerRef.current?.focus();
      });
    });
  }, []);

  const onDelete = useCallback(
    async (task: TaskSummary) => {
      focusAfterDelete(task.id);
      setHiddenIds((ids) => new Set([...ids, task.id]));
      // 先从缓存里拿掉：确认已经点过了，界面没有理由再等一个来回。
      const removed = removeTaskFromCache(client, task.id) ?? task;
      queueRef.current?.schedule(task.id, removed);
      toast.show({
        title: "任务已删除",
        description: task.title,
        variant: "success",
        // 停留时长 = 撤销窗口。两者必须相等：toast 还挂着「撤销」而请求
        // 已经发出去了，那颗按钮就是在骗人；反过来窗口还开着 toast 却没了，
        // 撤销就变成一个找不到入口的功能。
        duration: UNDO_WINDOW_MS,
        action: {
          label: "撤销",
          onClick: () => {
            if (queueRef.current?.undo(task.id)) toast.info("已撤销删除", task.title);
          },
        },
      });
    },
    [client, focusAfterDelete, toast],
  );

  const onRename = useCallback(
    async (task: TaskSummary, title: string) => {
      await renameTask(task.id, title, task.title_revision);
      toast.success("名称已更新");
      refresh();
    },
    [refresh, toast],
  );

  const health = healthQuery.data;
  /* 「排队中」和「没人来领」在屏幕上长得一模一样。服务端自己知道差别
     （/api/health 的 gates 列出缺哪几件），只是过去没人把它讲给用户。
     只在**自己确实有任务在等**的时候才挂这条横幅：没有任务时它是一条
     与你无关的运维通知。 */
  const serviceDown = Boolean(health && !health.ok && health.gates.length > 0 && hasActive);

  return (
    <div className={styles.page}>
      <Sprite />
      <TopBar
        user={user}
        notice={notice}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenDialog={setDialog}
        searchTriggerRef={searchTriggerRef}
        avatarTriggerRef={avatarTriggerRef}
      />
      <main className={styles.main}>
        <div className={styles.wrap}>
          <Composer
            onSubmitting={setSubmittingTask}
            capacity={capacityQuery.data}
            onCreated={onCreated}
            handleRef={composerRef}
            onOpenDialog={setDialog}
            /* 列表为空、以及页面刚加载还没拿到列表时自动聚焦：那两种情况下
               这一屏唯一能做的事就是新建一条。列表里已经有东西之后不再抢焦点。 */
            autoFocus={tasks === undefined || tasks.length === 0}
          />
          {serviceDown ? (
            <div className={styles.serviceBanner} role="status" data-testid="service-banner">
              <ClockIcon size={18} />
              <div>
                <b>转录服务未运行，任务会一直排队</b>
                {/* gates 是服务端给的整句话，直接展示，不在前端另写一套解释。 */}
                <p>{health?.gates.join("；")}</p>
              </div>
            </div>
          ) : null}
          <TaskList
            tasks={tasks}
            limits={mediaLimitsOf(capacityQuery.data)}
            loading={tasksQuery.isPending}
            error={tasksQuery.error}
            filter={filter}
            onFilterChange={setFilter}
            enterIds={enterDone ? null : enterIds.current}
            freshId={freshId}
            highlightId={highlightId}
            /* 进度补间时长 = 真实数据到达的节拍。CSS 的 --dur-tick 是 v3 的设计标称值，
               这里让补间与轮询周期严格相等，于是每一格刚好接上下一格，
               进度条是连续在走的，而不是每两秒跳一下。 */
            tweenMs={POLL_INTERVAL_MS}
            intakeBlocked={intakeBlockReason(capacityQuery.data)}
            onRetry={onRetry}
            onDelete={onDelete}
            onRename={onRename}
            onReload={refresh}
            onReupload={() => composerRef.current?.pickFile()}
            onFocusInput={() => composerRef.current?.focus()}
            onPickFile={() => composerRef.current?.pickFile()}
            onOpenExtension={() => setDialog("extension")}
          />
        </div>
      </main>
      <SearchDialog
        open={searchOpen}
        onOpenChange={(next) => {
          setSearchOpen(next);
          // ⌘K 打开时没有触发元素，Radix 关闭后会把焦点丢回 <body>；
          // 手动还给顶栏那个搜索按钮，键盘用户接着 Tab 才不会从头开始。
          if (!next) requestAnimationFrame(() => searchTriggerRef.current?.focus());
        }}
      />

      {/* 五个设置弹窗。全部受控：状态在这里，顶栏只发「打开哪一个」。 */}
      <AiSettingsDialog open={dialog === "ai"} onOpenChange={closeDialog} user={user} />
      <StorageDialog open={dialog === "storage"} onOpenChange={closeDialog} />
      <ExtensionDialog
        open={dialog === "extension"}
        onOpenChange={closeDialog}
        bridge={extension}
      />
      <RecordDialog
        open={dialog === "record"}
        onOpenChange={closeDialog}
        capacityReason={intakeBlockReason(capacityQuery.data)}
        onCreated={onCreated}
      />
      <PasteSubtitlesDialog
        open={dialog === "paste"}
        onOpenChange={closeDialog}
        onCreated={onCreated}
        onOpenExtension={() => setDialog("extension")}
      />
    </div>
  );
}
