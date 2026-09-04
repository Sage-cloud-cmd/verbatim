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
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { fetchCapacity, isActive, listTasks, type CapacitySnapshot, type TaskSummary } from "../api/tasks";

/** 与老代码相同的 2 秒。同时也是进度条补间的时长，见 TaskRow 的说明。 */
export const POLL_INTERVAL_MS = 2000;

export const TASKS_KEY = ["tasks"] as const;
export const CAPACITY_KEY = ["capacity"] as const;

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

export function useCapacity(hasActive: boolean) {
  return useQuery({
    queryKey: CAPACITY_KEY,
    queryFn: ({ signal }) => fetchCapacity(signal),
    staleTime: 0,
    // 全局队列会被别人占用，所以只要自己这边还有任务在跑就一起刷；
    // 全空闲时不轮询，靠提交/删除后的 invalidate 与切回标签页刷新。
    refetchInterval: hasActive ? POLL_INTERVAL_MS : false,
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

export type { CapacitySnapshot, TaskSummary };
