/**
 * 对话线程的数据层。
 *
 * 两个 query，一个写缓存的工具集：
 *
 *   `useChatThreads`  线程列表（标题、轮数、只读、剩余保留期）
 *   `useChatThread`   某条线程的全部消息
 *
 * 为什么用 query 而不是自己 `useEffect + fetch`：**审计 B6 说切换对话线程
 * 完全没有加载态**。老实现用 `state.chatThreadRequest` 序号手写竞态保护，
 * 但从点下拉框到消息渲染之间是一片空白——用户不知道是在加载、还是这条对话
 * 本来就是空的。把线程 id 放进 queryKey 之后，「这条线程是不是第一次加载」
 * 由 `isPending` 直接给出，且切走再切回来是缓存命中、瞬间显示。
 *
 * 消息用 `staleTime: Infinity`：一条线程的历史只会因为「我们自己提了一个问题」
 * 而变化，而那一次变化由 `appendTurn` 直接写回缓存。让它自动重新拉取只会
 * 在切 tab、切窗口时把刚看到的回答重刷一遍。
 */
import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../api/client";
import {
  fetchConversation,
  listConversations,
  type ChatThread,
} from "../api/detail";
import { appendTurn, nextThreadAfter, type ConversationDetail } from "./threads";

export const threadsKey = (taskId: string) => ["chat-threads", taskId] as const;
export const threadKey = (taskId: string, threadId: string) =>
  ["chat-thread", taskId, threadId] as const;

export interface ThreadListData {
  items: ChatThread[];
  retention_hours: number;
}

/**
 * @param enabled 只有任务真的可以问答（成功且有片段）时才拉列表。
 *                任务还在转录时拉一次只会拿到空数组，白白多一个请求。
 */
export function useChatThreads(taskId: string, enabled: boolean) {
  return useQuery<ThreadListData>({
    queryKey: threadsKey(taskId),
    queryFn: ({ signal }) => listConversations(taskId, signal),
    enabled: Boolean(taskId) && enabled,
    // 保留期剩余秒数会走，但它只用于一句提示文案，不值得轮询。
    staleTime: 60_000,
    retry: (count, error) => (error instanceof ApiError && error.status < 500 ? false : count < 1),
  });
}

export function useChatThread(taskId: string, threadId: string | null) {
  return useQuery<ConversationDetail>({
    // threadId 为 null 时 query 是 disabled 的，key 里的空串不会被真的用到。
    queryKey: threadKey(taskId, threadId ?? ""),
    queryFn: ({ signal }) => fetchConversation(taskId, threadId as string, signal),
    enabled: Boolean(taskId) && Boolean(threadId),
    staleTime: Infinity,
    retry: (count, error) => (error instanceof ApiError && error.status < 500 ? false : count < 1),
  });
}

/** 缓存写入。集中在这里，免得组件里到处 setQueryData 拼错 key。 */
export function useConversationCache(taskId: string) {
  const client = useQueryClient();

  /** 一次问答落地：把新的两条消息接进线程，并让列表去对账（标题/轮数/续期）。 */
  const commitTurn = useCallback(
    (turn: Parameters<typeof appendTurn>[1]): void => {
      const key = threadKey(taskId, turn.thread.id);
      const current = client.getQueryData<ConversationDetail>(key);
      client.setQueryData<ConversationDetail>(key, appendTurn(current, turn));
      // 这条线程之前从没加载过、而它又不是刚建的 → 本地只有最后一轮，
      // 剩下的历史得从服务端补回来，否则用户会以为前面的对话丢了。
      if (!current && turn.thread.message_count > 2) {
        void client.invalidateQueries({ queryKey: key });
      }
      void client.invalidateQueries({ queryKey: threadsKey(taskId) });
    },
    [client, taskId],
  );

  /** 删除落地：本地摘掉这一条并选出下一条，再让列表去对账。 */
  const dropThread = useCallback(
    (threadId: string): string | null => {
      client.removeQueries({ queryKey: threadKey(taskId, threadId) });
      const list = client.getQueryData<ThreadListData>(threadsKey(taskId));
      const { items, nextId } = nextThreadAfter(list?.items ?? [], threadId);
      if (list) client.setQueryData<ThreadListData>(threadsKey(taskId), { ...list, items });
      void client.invalidateQueries({ queryKey: threadsKey(taskId) });
      return nextId;
    },
    [client, taskId],
  );

  /** 服务端说这条线程只读/已被删（409/404）时，重新对一次账。 */
  const resync = useCallback(
    (threadId: string | null): void => {
      void client.invalidateQueries({ queryKey: threadsKey(taskId) });
      if (threadId) void client.invalidateQueries({ queryKey: threadKey(taskId, threadId) });
    },
    [client, taskId],
  );

  return { commitTurn, dropThread, resync };
}
