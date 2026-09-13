/**
 * 任务本体的数据层。
 *
 * 轮询节拍与老实现一致：pending / processing 时 3 秒一次，落定即停。
 * 老实现另有一条重要优化必须保留——**只有 title / title_revision / status /
 * segments 数量变化时才整页重渲染**，否则轮询会打断正在观看的播放器。
 * React 按 key 复用 DOM，天然不会重建整棵树，但「任务对象换了新引用」仍会让
 * 所有 memo 失效，长转录下就是每 3 秒一次的整列表 diff。所以这里用
 * `structuralSharing` 让 TanStack 在内容没变时保留旧引用。
 *
 * 401 的处理分两种情形，理由是它们对用户意味着不同的事：
 *   · 首屏就 401 → 会话不存在，跳登录页（带 next 回到本页）
 *   · 已经打开、轮询时 401 → 会话在阅读过程中过期。此时直接跳转会把用户
 *     正在看的内容抹掉，所以停表并交给页面显示一句可操作的说明。
 */
import { useEffect } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { ApiError, loginUrl } from "../api/client";
import { fetchHealth, fetchTask, type HealthSnapshot, type TaskDetail } from "../api/detail";

/** 与老实现相同的 3 秒。 */
export const DETAIL_POLL_INTERVAL_MS = 3000;

export const taskKey = (taskId: string) => ["detail-task", taskId] as const;
export const HEALTH_KEY = ["health"] as const;

const ACTIVE = new Set(["pending", "processing"]);

export function useDetailTask(taskId: string) {
  const query = useQuery({
    queryKey: taskKey(taskId),
    // 轮询一律 silent：跳转的决定在下面按「有没有数据」来做。
    queryFn: ({ signal }) => fetchTask(taskId, { silent401: true, signal }),
    enabled: Boolean(taskId),
    staleTime: 0,
    retry: (count, error) => {
      // 401/403/404 重试没有意义，只会让用户多等两轮。
      if (error instanceof ApiError && error.status < 500) return false;
      return count < 1;
    },
    refetchInterval: (item) => {
      const data = item.state.data;
      return data && ACTIVE.has(data.status) ? DETAIL_POLL_INTERVAL_MS : false;
    },
  });

  // 首屏 401：会话根本不存在，按老页面的行为跳登录页并带 next。
  const unauthorizedOnFirstLoad =
    query.error instanceof ApiError && query.error.status === 401 && !query.data;
  useEffect(() => {
    if (unauthorizedOnFirstLoad) window.location.assign(loginUrl());
  }, [unauthorizedOnFirstLoad]);

  return query;
}

/**
 * `/api/health` 只用来决定「存入 Obsidian」这一项出不出现（沿用老逻辑）。
 * 拿不到就当没配置——菜单里少一项，比点了以后 409 好。
 */
export function useHealth() {
  return useQuery<HealthSnapshot>({
    queryKey: HEALTH_KEY,
    queryFn: ({ signal }) => fetchHealth(signal),
    staleTime: 5 * 60_000,
    retry: 0,
  });
}

export function invalidateTask(client: QueryClient, taskId: string): void {
  void client.invalidateQueries({ queryKey: taskKey(taskId) });
}

/** 把一次写操作的结果直接写回缓存，省掉一次往返，也让乐观锁字段立刻生效。 */
export function patchTask(
  client: QueryClient,
  taskId: string,
  patch: Partial<TaskDetail>,
): void {
  client.setQueryData<TaskDetail>(taskKey(taskId), (current) =>
    current ? { ...current, ...patch } : current,
  );
}

/**
 * 切回标签页立刻刷新一次。
 * 后台标签页里定时器会被节流到分钟级，等下一个 tick 意味着用户回来后
 * 先看到一份过期的状态。老详情页没有这个监听。
 */
export function useRefreshOnVisible(taskId: string): void {
  const client = useQueryClient();
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") invalidateTask(client, taskId);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [client, taskId]);
}
