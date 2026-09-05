/**
 * 对话线程的状态判定与文案。
 *
 * 全部是纯函数，不碰 React、不碰 DOM——线程的三个「说不清就会出事」的判断
 * （只读、过期、删完之后选谁）值得被单测钉住，而不是埋在组件的 JSX 里：
 *
 *   1. **只读**：线程记录了它被创建时的 `content_revision`。用户改过一条字幕
 *      之后，任务的 revision 会涨，旧线程引用的时间点和原文可能已经对不上，
 *      服务端会用 409 拒绝继续提问。前端必须在用户敲完一整段问题**之前**
 *      就把这件事说清楚，而不是等他按下发送才弹一个错。
 *   2. **过期**：线程有保留期（默认 7 天，最后一次交流后续期）。
 *      剩余 ≤24 小时时服务端把 `expires_soon` 置真，界面要提醒导出。
 *   3. **删除后选谁**：老实现删完直接重新拉一次列表再选第一条，
 *      中间会闪一下空态。这里先在本地把该删的那条摘掉并选出下一条，
 *      刷新只用来对账。
 *
 * 本文件是纯函数、无 React、无 DOM，可以直接被 node --test 加载。
 */
import type { ChatMessage, ChatThread } from "../api/detail";

/**
 * 这条线程是不是只读。
 *
 * 服务端已经给了 `stale`，这里仍然再算一次 revision 比对，因为两者的时机不同：
 * `stale` 是**列表被拉取那一刻**的判断，而用户可能在拉取之后才编辑了字幕
 * （编辑片段会让 `content_revision` 立刻涨，见 api/detail.ts 的级联失效说明）。
 * 只信 `stale` 会让界面在那个窗口里继续鼓励用户提问，然后收一个 409。
 */
export function threadReadOnly(
  thread: ChatThread | null | undefined,
  contentRevision: number | null | undefined,
): boolean {
  if (!thread) return false;
  if (thread.stale) return true;
  if (contentRevision === null || contentRevision === undefined) return false;
  return Number(thread.content_revision) !== Number(contentRevision);
}

/** 线程列表里那一行的标签：标题 · N 轮 · 旧字幕。 */
export function threadLabel(thread: ChatThread, contentRevision: number | null | undefined): string {
  const rounds = thread.message_count ? Math.ceil(thread.message_count / 2) : 0;
  const parts = [thread.title || "未命名对话"];
  if (rounds > 0) parts.push(`${rounds} 轮`);
  if (threadReadOnly(thread, contentRevision)) parts.push("旧字幕");
  return parts.join(" · ");
}

/**
 * 保留期文案。
 *
 * 老实现在这里写「约 N 天后清理」，但 N 是按剩余秒数**向上取整到天**算的，
 * 于是剩 25 小时会显示「约 2 天」。这里保留同样的口径（用户已经习惯了这个
 * 数字，改口径会让人以为保留期变了），只把 ≤24 小时那一档换成明确的小时数。
 */
export function describeRetention(
  thread: ChatThread | null | undefined,
  retentionHours: number | null | undefined,
): string {
  if (!thread) {
    const days = Math.max(1, Math.round((Number(retentionHours) || 168) / 24));
    return `新对话会在最后一次交流 ${days} 天后清理`;
  }
  const seconds = Math.max(0, Number(thread.remaining_seconds) || 0);
  const hours = Math.ceil(seconds / 3600);
  if (thread.expires_soon) return `将在约 ${Math.max(1, hours)} 小时后清理，需要就先导出`;
  return `最后一次交流后自动续期 · 约 ${Math.max(1, Math.ceil(hours / 24))} 天后清理`;
}

/** 只读线程的解释。说清楚「为什么」和「现在怎么办」，不要只说一句「已只读」。 */
export function describeReadOnly(
  thread: ChatThread,
  contentRevision: number | null | undefined,
): string {
  const from = Number(thread.content_revision) || 0;
  const now = Number(contentRevision) || 0;
  const versions = now > from ? `（第 ${from} 版 → 第 ${now} 版）` : "";
  return (
    `转录被编辑过${versions}，这段对话是基于改动之前的字幕生成的，` +
    `里面的时间点和引用可能已经对不上，所以它转成了只读。` +
    `内容仍然完整保留，可以继续查看和导出；要接着问，新建一段对话即可。`
  );
}

/**
 * 删掉某条线程之后应该选谁。
 *
 * 规则与老实现一致：按服务端给的顺序（`updated_at DESC`）选剩下的第一条，
 * 一条都不剩就回到「新对话」。
 */
export function nextThreadAfter(
  items: readonly ChatThread[],
  deletedId: string,
): { items: ChatThread[]; nextId: string | null } {
  const remaining = items.filter((item) => item.id !== deletedId);
  return { items: remaining, nextId: remaining[0]?.id ?? null };
}

export interface ConversationDetail {
  thread: ChatThread;
  messages: ChatMessage[];
}

/**
 * 一次问答落地后，把新的 user/assistant 两条消息接到已有历史后面。
 *
 * 为什么要在本地接而不是重新拉一遍：重新拉会让整个列表先变成 pending，
 * 用户刚看到的回答会闪一下再回来。服务端返回的这两条就是刚写进库的那两条，
 * 直接接上即可；`thread` 也换成响应里的新对象，`message_count` 与
 * `remaining_seconds`（续期后）都跟着更新。
 */
export function appendTurn(
  current: ConversationDetail | undefined,
  turn: { thread: ChatThread; user_message: ChatMessage; assistant_message: ChatMessage },
): ConversationDetail {
  const history = current?.messages ?? [];
  return {
    thread: turn.thread,
    messages: [...history, turn.user_message, turn.assistant_message],
  };
}
