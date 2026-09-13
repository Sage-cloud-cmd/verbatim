/**
 * 任务列表的数据层。
 *
 * 审计结论（B2）是这一层要解决的核心问题：老代码每 2 秒把整张表
 * `innerHTML` 重画一遍，于是
 *   · CSS 里写好的进度条 `transition:width .3s` 永远不会执行（节点每次都是新的）
 *   · 鼠标悬停状态在重绘瞬间丢失
 *   · 键盘焦点每 2 秒被扔回 <body>
 * 这里换成 TanStack Query 拿数据 + React 按 `key={task.id}` 复用 DOM 节点：
 * 同一条任务始终是同一个 DOM 元素，只有变化的字段被写进去，
 * 于是进度条的补间是真的在跑，焦点和 hover 也不会被打断。
 *
 * 轮询策略与老代码保持一致：有 pending/processing 才 2 秒一次，
 * 全部落定就停。另外补上老代码缺的 visibilitychange —— 切回标签页立刻刷新一次，
 * 而不是干等下一个 tick。
 */
// 带 .ts 后缀的那几个 import 与 api/tasks.ts 抬头是同一个理由：这一段的
// 缓存读写（optimisticTask / insertTaskAtTop / removeTaskFromCache /
// restoreTaskToCache）要能被 `node --test` 直接跑起来——它们是「乐观更新」
// 的全部逻辑，而乐观更新错了不会报错，只会让屏幕上多一行或少一行。
// Node 的 ESM 解析不替你补后缀。
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  fetchCapacity,
  fetchHealthGates,
  isActive,
  listTasks,
  type CapacitySnapshot,
  type HealthGates,
  type TaskSummary,
} from "../api/tasks.ts";

/** 与老代码相同的 2 秒。同时也是进度条补间的时长，见 TaskRow 的说明。 */
export const POLL_INTERVAL_MS = 2000;

export const TASKS_KEY = ["tasks"] as const;
export const CAPACITY_KEY = ["capacity"] as const;
export const HEALTH_KEY = ["health"] as const;

/**
 * @param pollInBackground 窗口失焦时是否继续轮询。
 *
 * 默认（false）是对的：没人在看的时候没必要每 2 秒问一次服务端。
 * 但「完成时通知我」开着的时候必须改成 true——那个功能恰恰只在用户离开页面时
 * 才推送，而 TanStack Query 默认在窗口失焦时停表，两者叠在一起等于通知永远发不出。
 * 这是真实浏览器验证里实测到的：服务端已经 success，前台列表还停在「转录中」。
 */
export function useTaskList(pollInBackground = false) {
  return useQuery({
    queryKey: TASKS_KEY,
    queryFn: ({ signal }) => listTasks(signal),
    // 轮询本身负责新鲜度；staleTime 留着会让手动刷新拿到缓存。
    staleTime: 0,
    refetchInterval: (query) => {
      const data = query.state.data;
      // 没有活动任务就停表：这是老代码里做对的一条，保留。
      return data && data.some(isActive) ? POLL_INTERVAL_MS : false;
    },
    refetchIntervalInBackground: pollInBackground,
  });
}

/**
 * 容量水位的刷新节拍。
 *
 * 原来是 2 秒——和任务列表同频。两条请求于是永远成对出现，容量的请求数
 * 与列表一样多，但它承载的信息只有四个数字，而且其中三个在用户自己这一
 * 侧根本没变。
 *
 * 为什么不改成「任务列表变了才刷」（另一个候选方案）：`active_total`
 * 是**全站**在跑的任务数，别人提交、别人跑完都会改它，而那些事件在自己
 * 这份列表里一点痕迹都没有。数据驱动刷新会让「队列 10/10、按钮禁用」
 * 在别人跑完之后继续挂着，直到自己碰巧动了一下——用户看到的是一个不会
 * 恢复的死按钮。所以保留定时刷新，只把节拍从 2 秒放到 6 秒：请求数降到
 * 三分之一，而这道闸最坏也只会晚 6 秒放行。
 */
export const CAPACITY_INTERVAL_MS = 6000;

export function useCapacity(hasActive: boolean) {
  return useQuery({
    queryKey: CAPACITY_KEY,
    queryFn: ({ signal }) => fetchCapacity(signal),
    staleTime: 0,
    // 全局队列会被别人占用，所以只要自己这边还有任务在跑就一起刷；
    // 全空闲时不轮询，靠提交/删除后的 invalidate 与切回标签页刷新。
    refetchInterval: hasActive ? CAPACITY_INTERVAL_MS : false,
  });
}

/** 运行状态的轮询节拍。它变化极慢（有人装了 ffmpeg / 起了 worker），30 秒足够。 */
export const HEALTH_INTERVAL_MS = 30_000;

/**
 * 转录服务到底在不在跑。
 *
 * 没有 worker 的时候，任务提交之后会一直停在「排队中」——界面上没有任何
 * 东西说明「不是慢，是根本没人来领」。真实浏览器验证里这一条最伤：
 * 用户会反复刷新、再提交一遍、以为自己链接贴错了。
 *
 * 只在页面可见时轮询：这条横幅是给正在看的人读的，切走之后每 30 秒问一次
 * 服务端只是白费电。
 */
export function useHealthGates() {
  return useQuery<HealthGates>({
    queryKey: HEALTH_KEY,
    queryFn: ({ signal }) => fetchHealthGates(signal),
    staleTime: HEALTH_INTERVAL_MS,
    refetchInterval: HEALTH_INTERVAL_MS,
    // 页面不可见时停表（这是默认行为，写出来是因为它是有意的，不是遗漏）：
    // 这条横幅是给正在看的人读的，切走之后每 30 秒问一次只是白费电。
    refetchIntervalInBackground: false,
  });
}

export function invalidateWorkbench(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: TASKS_KEY });
  void client.invalidateQueries({ queryKey: CAPACITY_KEY });
}

/**
 * 切回标签页立刻刷新一次。
 *
 * 后台标签页里 setInterval 会被节流到分钟级，等下一个 tick 意味着用户回来后
 * 会先看到一份过期的列表。老代码 grep 不到任何 visibilitychange 监听。
 */
export function useRefreshOnVisible(): void {
  const client = useQueryClient();
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") invalidateWorkbench(client);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [client]);
}

/**
 * 一次「提交成功」到底是新建了任务，还是撞上了已有的那一条。
 *
 * 两种结果在界面上要走**不同**的路：新建的那条从上面落下来，重复的那条
 * 已经在列表里某个位置，正确的动作是把它滚进视野并高亮一下，而不是再演
 * 一次入场动画（那会让人以为又建了一条）。
 */
export type CreatedKind = "new" | "duplicate";

/* ── 乐观更新 ─────────────────────────────────────────────────────────────
   提交成功之后，界面**立刻**要有那一行。原来的做法是 `invalidateQueries`，
   于是「按下 → 行出现」= 提交请求 + 列表请求两个来回：4G 档实测 387ms，
   其中后半段完全是在等一份服务端已经知道、我们手上也已经有的数据。

   这里的写法只做两件事：把返回的任务塞进缓存的第一位，然后照常 invalidate
   让服务端的版本覆盖它。中间这一小段时间里屏幕上是「我们以为的」那一行，
   而它的 id、标题、状态都来自刚刚那个响应，不是猜的。 */

/** 把接口返回的（可能不全的）任务补成一条能直接渲染的行。 */
export function optimisticTask(seed: Partial<TaskSummary> & { id: string }): TaskSummary {
  const now = new Date().toISOString();
  return {
    id: seed.id,
    title: seed.title ?? "新任务（解析中…）",
    source_type: seed.source_type ?? "upload",
    status: seed.status ?? "pending",
    progress: seed.progress ?? 0,
    stage: seed.stage ?? "排队等待处理",
    error: seed.error ?? null,
    duration: seed.duration ?? null,
    language: seed.language ?? null,
    title_revision: seed.title_revision ?? 0,
    title_user_edited: seed.title_user_edited ?? false,
    content_revision: seed.content_revision ?? 0,
    imported_transcript: seed.imported_transcript ?? false,
    created_at: seed.created_at ?? now,
    updated_at: seed.updated_at ?? now,
    completed_at: seed.completed_at ?? null,
    queued_at: seed.queued_at ?? now,
    started_at: seed.started_at ?? null,
    attempts: seed.attempts ?? 0,
    queue_position: seed.queue_position ?? null,
    queue_eta_seconds: seed.queue_eta_seconds ?? null,
    queue_duration_known: seed.queue_duration_known ?? null,
    queue_stage: seed.queue_stage ?? "",
    // 新任务不是失败态，重试按钮不该出现；服务端下一次返回会覆盖这两支。
    retryable: seed.retryable ?? false,
    retry_block_reason: seed.retry_block_reason ?? null,
  };
}

/**
 * 把一条任务插到列表最前面。
 * @returns 插入前的列表，失败时用它回滚（`restoreTasks`）。
 */
export function insertTaskAtTop(
  client: QueryClient,
  task: TaskSummary,
): TaskSummary[] | undefined {
  const previous = client.getQueryData<TaskSummary[]>(TASKS_KEY);
  client.setQueryData<TaskSummary[]>(TASKS_KEY, (current) => {
    const rest = (current ?? []).filter((item) => item.id !== task.id);
    return [task, ...rest];
  });
  return previous;
}

/**
 * 立刻把一行从缓存里拿掉。
 * @returns 被拿掉的那条（撤销时原样放回去），没找到时返回 undefined。
 */
export function removeTaskFromCache(
  client: QueryClient,
  taskId: string,
): TaskSummary | undefined {
  const current = client.getQueryData<TaskSummary[]>(TASKS_KEY);
  const removed = current?.find((item) => item.id === taskId);
  if (!current) return removed;
  client.setQueryData<TaskSummary[]>(
    TASKS_KEY,
    current.filter((item) => item.id !== taskId),
  );
  return removed;
}

/**
 * 把撤销掉的那一行放回去。
 *
 * 放回**原来的位置**而不是列表头：列表按创建时间倒序，撤销一次删除不该让
 * 那一行跳到最上面——用户会以为自己不小心新建了一条。
 */
export function restoreTaskToCache(client: QueryClient, task: TaskSummary): void {
  client.setQueryData<TaskSummary[]>(TASKS_KEY, (current) => {
    const list = current ?? [];
    if (list.some((item) => item.id === task.id)) return list;
    const at = list.findIndex(
      (item) => (item.created_at ?? "") < (task.created_at ?? ""),
    );
    if (at < 0) return [...list, task];
    return [...list.slice(0, at), task, ...list.slice(at)];
  });
}

/** 回滚到某次乐观写入之前的整份列表。 */
export function restoreTasks(client: QueryClient, previous: TaskSummary[] | undefined): void {
  if (previous === undefined) return;
  client.setQueryData<TaskSummary[]>(TASKS_KEY, previous);
}

export type { CapacitySnapshot, HealthGates, TaskSummary };
