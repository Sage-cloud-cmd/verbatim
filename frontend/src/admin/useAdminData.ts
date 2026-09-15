/**
 * 后台的数据层。
 *
 * 与工作台同一套做法（TanStack Query 拿数据、React 按 key 复用 DOM），
 * 但节拍完全不同：
 *   · 账号列表、邀请码、操作记录、共享 AI **不轮询**。它们只在自己被改动、
 *     或站长按「刷新」时重取——后台的数据不会自己动，2 秒一次只是白问。
 *   · 只有运行概览按 30 秒刷新：队列水位与磁盘剩余是**别人**在改的。
 *     `refetchIntervalInBackground` 保持默认的 false：没人在看这一页的时候
 *     不该每 30 秒叫醒一次服务端。
 *
 * 每一次写操作之后要失效哪几张表，统一由下面 `invalidateAfterAccountAction`
 * 决定，不要在各个组件里各写各的——老后台正是因为漏了 registration，
 * 删完账号后「注册与名额」会一直停在旧数字。
 */
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";

import {
  fetchAudit,
  fetchOverview,
  fetchRegistration,
  fetchExtensionDownload,
  fetchSharedAI,
  listAdminUsers,
  listInvites,
} from "../api/admin";
import { fetchMe } from "../api/session";

export const ME_KEY = ["me"] as const;
export const USERS_KEY = ["admin", "users"] as const;
export const OVERVIEW_KEY = ["admin", "overview"] as const;
export const REGISTRATION_KEY = ["admin", "registration"] as const;
export const INVITES_KEY = ["admin", "invites"] as const;
export const AUDIT_KEY = ["admin", "audit"] as const;
export const SHARED_AI_KEY = ["admin", "shared-ai"] as const;
export const EXTENSION_KEY = ["admin", "extension"] as const;

/** 运行概览的刷新节拍。队列与磁盘是别人在改的，其余几张表都不轮询。 */
export const OVERVIEW_POLL_MS = 30_000;

export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: ({ signal }) => fetchMe(signal) });
}

export function useOverview() {
  return useQuery({
    queryKey: OVERVIEW_KEY,
    queryFn: ({ signal }) => fetchOverview(signal),
    staleTime: 0,
    refetchInterval: OVERVIEW_POLL_MS,
  });
}

export function useUsers() {
  return useQuery({
    queryKey: USERS_KEY,
    queryFn: ({ signal }) => listAdminUsers(signal),
    staleTime: 0,
  });
}

export function useRegistration() {
  return useQuery({
    queryKey: REGISTRATION_KEY,
    queryFn: ({ signal }) => fetchRegistration(signal),
    staleTime: 0,
  });
}

export function useInvites() {
  return useQuery({
    queryKey: INVITES_KEY,
    queryFn: ({ signal }) => listInvites(signal),
    staleTime: 0,
  });
}

export function useAudit() {
  return useQuery({
    queryKey: AUDIT_KEY,
    queryFn: ({ signal }) => fetchAudit(100, signal),
    staleTime: 0,
  });
}

export function useSharedAI() {
  return useQuery({
    queryKey: SHARED_AI_KEY,
    queryFn: ({ signal }) => fetchSharedAI(signal),
    staleTime: 0,
  });
}

/**
 * 账号上的任何写操作之后要重取的四张表。
 *
 * registration 也在里面：删号 / 建号会改变已用名额，漏掉它「剩余名额」
 * 就会停在旧数字（老后台原来的毛病）。audit 也在里面：每一条写操作
 * 服务端都会记一笔，操作记录必须当场能看见。
 */
export function invalidateAfterAccountAction(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: USERS_KEY });
  void client.invalidateQueries({ queryKey: OVERVIEW_KEY });
  void client.invalidateQueries({ queryKey: AUDIT_KEY });
  void client.invalidateQueries({ queryKey: REGISTRATION_KEY });
}

export function invalidateAfterAccessAction(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: REGISTRATION_KEY });
  void client.invalidateQueries({ queryKey: INVITES_KEY });
  void client.invalidateQueries({ queryKey: OVERVIEW_KEY });
  void client.invalidateQueries({ queryKey: AUDIT_KEY });
}

export function invalidateAfterSharedAIAction(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: SHARED_AI_KEY });
  void client.invalidateQueries({ queryKey: AUDIT_KEY });
}

export function useExtensionDownload() {
  return useQuery({
    queryKey: EXTENSION_KEY,
    queryFn: ({ signal }) => fetchExtensionDownload(signal),
    staleTime: 0,
  });
}

export function invalidateAfterExtensionAction(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: EXTENSION_KEY });
  void client.invalidateQueries({ queryKey: AUDIT_KEY });
}

/** 「刷新」按钮：把这一页读过的每一张表都作废重取。 */
export function useRefreshAll(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    await client.invalidateQueries({ queryKey: ["admin"] });
  }, [client]);
}

/**
 * 切回标签页立刻刷新一次概览。
 *
 * 后台标签页里 setInterval 会被节流到分钟级，等下一个 tick 意味着站长回来后
 * 先看到的是一份过期的队列与磁盘水位。
 */
export function useRefreshOverviewOnVisible(): void {
  const client = useQueryClient();
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void client.invalidateQueries({ queryKey: OVERVIEW_KEY });
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [client]);
}
