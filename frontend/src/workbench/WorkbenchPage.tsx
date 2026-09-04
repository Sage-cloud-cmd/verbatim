/**
 * 工作台。
 *
 * 三块：顶栏 / 新建转录 / 任务列表。没有营销叙事、没有第二套导航、
 * 没有「首页 ↔ 所有文件」两个视图 —— 用户的工作对象（任务列表）就是这一屏的主角。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useToast } from "../components/Toast";
import { deleteTask, isActive, renameTask, retryTask, type TaskSummary } from "../api/tasks";
import { fetchMe, type CurrentUser } from "../api/session";
import { intakeBlockReason } from "./capacity";
import { Composer } from "./Composer";
import { SearchDialog } from "./SearchDialog";
import { Sprite } from "./Sprite";
import { TaskList, type TaskFilter } from "./TaskList";
import { TopBar } from "./TopBar";
import { useCompletionNotice, useNotifyOnFinish } from "./useCompletionNotice";
import {
  invalidateWorkbench,
  POLL_INTERVAL_MS,
  useCapacity,
  useRefreshOnVisible,
  useTaskList,
} from "./useTasks";
import styles from "./workbench.module.css";

export function WorkbenchPage() {
  const client = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [freshId, setFreshId] = useState<string | null>(null);
  const [user, setUser] = useState<CurrentUser | undefined>(undefined);
  const searchTriggerRef = useRef<HTMLButtonElement | null>(null);

  // 顺序有讲究：先知道通知开着没有，任务列表才知道要不要在后台继续轮询——
  // 「完成时通知我」只在用户离开页面时推送，而默认的轮询恰好在那时停表。
  const notice = useCompletionNotice();
  const notifying = notice.state === "on";
  const tasksQuery = useTaskList(notifying);
  const tasks = tasksQuery.data;
  const hasActive = Boolean(tasks?.some(isActive));
  const capacityQuery = useCapacity(hasActive);
  useRefreshOnVisible();
  // 完成通知挂在这一份任务列表上：轮询已经在跑，不需要第二条数据通道。
  useNotifyOnFinish(tasks, notifying);

  // 入场 stagger 只在第一批数据到达时播一次。轮询回来的更新绝不重播，
  // 否则每 2 秒整列表闪一下，比不动还糟。
  const playedEnter = useRef(false);
  const playEnter = Boolean(tasks) && !playedEnter.current;
  useEffect(() => {
    if (tasks) playedEnter.current = true;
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

  const onCreated = useCallback(
    (taskId: string) => {
      setFreshId(taskId);
      setFilter("all");
      refresh();
      // 「刚落下」的标记只保留一次动画时长，否则每次重渲染都会再播一遍。
      window.setTimeout(() => setFreshId((current) => (current === taskId ? null : current)), 800);
    },
    [refresh],
  );

  const onRetry = useCallback(
    async (task: TaskSummary) => {
      await retryTask(task.id);
      refresh();
    },
    [refresh],
  );

  const onDelete = useCallback(
    async (task: TaskSummary) => {
      await deleteTask(task.id);
      refresh();
    },
    [refresh],
  );

  const onRename = useCallback(
    async (task: TaskSummary, title: string) => {
      await renameTask(task.id, title, task.title_revision);
      toast.success("名称已更新");
      refresh();
    },
    [refresh, toast],
  );

  return (
    <div className={styles.page}>
      <Sprite />
      <TopBar
        user={user}
        notice={notice}
        onOpenSearch={() => setSearchOpen(true)}
        searchTriggerRef={searchTriggerRef}
      />
      <main className={styles.main}>
        <div className={styles.wrap}>
          <Composer capacity={capacityQuery.data} onCreated={onCreated} />
          <TaskList
            tasks={tasks}
            loading={tasksQuery.isPending}
            error={tasksQuery.error}
            filter={filter}
            onFilterChange={setFilter}
            playEnter={playEnter}
            freshId={freshId}
            /* 进度补间时长 = 真实数据到达的节拍。CSS 的 --dur-tick 是 v3 的设计标称值，
               这里让补间与轮询周期严格相等，于是每一格刚好接上下一格，
               进度条是连续在走的，而不是每两秒跳一下。 */
            tweenMs={POLL_INTERVAL_MS}
            intakeBlocked={intakeBlockReason(capacityQuery.data)}
            onRetry={onRetry}
            onDelete={onDelete}
            onRename={onRename}
            onReload={refresh}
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
    </div>
  );
}
