/**
 * AI 问答面板（T5）。
 *
 * ── 线程创建是隐式的 ────────────────────────────────────────────────
 * 「＋新对话」**不发任何请求**，它只是把本地的 threadId 置空。真正建线程发生在
 * 第一次 `POST /questions` 不带 thread_id 时——服务端 `append_chat_turn`
 * 在 thread_id 为空时新建一条，标题取问题前 36 字（content.py）。
 * `POST /conversations` 那个端点确实存在（conversations.py:58），但老详情页
 * 从不调用，api/detail.ts 也刻意不导出它。核实过后沿用这套语义：
 * 好处是「点了新对话又走开」不会在数据库里留下一堆空线程。
 *
 * ── 历史上下文由服务端拼 ────────────────────────────────────────────
 * 后端每次自动取该线程最近 10 条消息作为上下文（content.py:502），
 * 前端只需要把 thread_id 递过去，不要自己拼历史再塞进 question 里。
 *
 * ── 只读（content_revision 不符）────────────────────────────────────
 * 线程记着它创建时的字幕版本。用户改过任何一条片段后任务的 content_revision
 * 会涨，服务端会用 409「这段对话基于旧字幕，已转为只读」拒绝继续提问。
 * 界面必须**在用户敲完一整段问题之前**就说清楚，而不是等他按下发送才弹错。
 *
 * ── AI Key 的处理 ───────────────────────────────────────────────────
 * BYOK 的 key 只经由 `aiHeaders(user)` 变成请求头，在本文件里既不落变量名
 * 之外的任何地方，也不进 URL、日志、toast 和错误文案。失败时展示的永远是
 * 服务端返回的 `detail`，不会把请求配置回显出来。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { askWithSignal } from "./request";
import { useToast } from "../components/Toast";
import { Button } from "../components/Button";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { ApiError } from "../api/client";
import { aiHeaders } from "../api/ai";
import { type ChatMessage, type TaskDetail } from "../api/detail";
import type { CurrentUser } from "../api/session";
import { canUseContent, statusExplanation } from "../detail/format";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { ThreadBar } from "./ThreadBar";
import { describeReadOnly, threadReadOnly } from "./threads";
import { useChatThread, useChatThreads, useConversationCache } from "./useConversations";
import styles from "./chat.module.css";

const NO_LOCAL_MODE: ReadonlySet<string> = new Set<string>();

export interface AskPanelProps {
  task: TaskDetail;
  user: CurrentUser | undefined;
  onOpenAI: () => void;
  active: boolean;
  followUp: { text: string; token: number } | null;
}

export function AskPanel({ task, user, onOpenAI, followUp, active }: AskPanelProps) {
  const taskId = task.id;
  const toast = useToast();
  const controllerRef = useRef<AbortController | null>(null);
  const [partialAnswer, setPartialAnswer] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [fallbackReasons, setFallbackReasons] = useState<Record<string, string>>({});
  useEffect(() => () => controllerRef.current?.abort(), []);
  const canAsk = canUseContent(task);

  const [threadId, setThreadId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  /** 服务端不持久化 `mode`，所以「这条是转录检索」只能记在本次会话里。 */
  const [localModeIds, setLocalModeIds] = useState<ReadonlySet<string>>(NO_LOCAL_MODE);

  useEffect(() => {
    if (!followUp) return;
    setDraft(followUp.text);
    setFocusToken((n) => n + 1);
  }, [followUp]);
  useEffect(() => {
    if (!pendingQuestion) return;
    const start = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 250);
    return () => window.clearInterval(timer);
  }, [pendingQuestion]);

  const threads = useChatThreads(taskId, canAsk);
  const thread = useChatThread(taskId, threadId);
  const cache = useConversationCache(taskId);

  // 首次拿到列表时接上最近一条对话（服务端按 updated_at DESC 排序），
  // 与老实现一致。只做一次——之后用户选了「新对话」就不该被列表刷新拽回去。
  const adopted = useRef(false);
  useEffect(() => {
    if (adopted.current || !threads.data) return;
    adopted.current = true;
    const first = threads.data.items[0];
    if (first) setThreadId(first.id);
  }, [threads.data]);

  const items = threads.data?.items ?? [];
  const activeThread = items.find((item) => item.id === threadId) ?? thread.data?.thread ?? null;
  const readOnly = threadReadOnly(activeThread, task.content_revision);
  const messages: readonly ChatMessage[] = thread.data?.messages ?? [];

  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  const ask = useAsyncAction(
    async (raw: string) => {
      const question = raw.trim();
      if (!question) return;
      const currentThread = threadIdRef.current;
      setPartialAnswer("");
      setPendingQuestion(question);
      setDraft("");
      try {
        const controller = new AbortController();
        controllerRef.current = controller;
        const result = await askWithSignal(taskId, question, currentThread, aiHeaders(user), controller.signal, setPartialAnswer);
        // 取消以后即使服务端已经落库，也不把迟到的响应灌回当前草稿。
        if (controller.signal.aborted) return;
        cache.commitTurn(result);
        // 隐式建线程：响应里的 thread.id 才是这条线程的真身份。
        setThreadId(result.thread.id);
        if (result.mode === "local" && result.assistant_message.id) {
          const id = result.assistant_message.id;
          setLocalModeIds((current) => new Set(current).add(id));
          setFallbackReasons((current) => ({ ...current, [id]: result.fallback_reason || "AI 暂不可用，已使用转录检索" }));
          toast.show({ title: "已使用转录检索", description: result.fallback_reason,
            variant: "info", action: { label: "打开 AI 设置", onClick: onOpenAI } });
        }
        setPartialAnswer("");
        setPendingQuestion(null);
        setFocusToken((token) => token + 1);
      } catch (error) {
        // 乐观回滚：这一问一答服务端没落库，界面上就不该留下痕迹。
        // 问题本身还给输入框——让用户重打一遍是最容易被原谅、也最不该犯的错。
        setPartialAnswer("");
        setPendingQuestion(null);
        setDraft(question);
        if (controllerRef.current?.signal.aborted) return;
        throw error;
      } finally {
        controllerRef.current = null;
      }
    },
    {
      onError: (error) => {
        if (!(error instanceof ApiError)) return;
        // 409 = 线程转只读 / 字幕已变；404 = 对话在别处被删或已过期。
        // 两种都要立刻对账，好让界面从「可以提问」切成正确的状态。
        if (error.status === 409) cache.resync(threadIdRef.current);
        if (error.status === 404) {
          const stale = threadIdRef.current;
          if (stale) cache.dropThread(stale);
          setThreadId(null);
        }
      },
    },
  );

  const askRun = ask.run;
  const submit = useCallback(() => void askRun(draft), [askRun, draft]);
  const suggest = useCallback((question: string) => void askRun(question), [askRun]);

  const onSelect = useCallback((next: string | null) => {
    adopted.current = true;
    setThreadId(next);
  }, []);

  const onDeleted = cache.dropThread;

  // 新消息、乐观气泡出现时把视野带到底部。
  const logRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = logRef.current;
    if (!node) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    node.scrollTo({ top: node.scrollHeight, behavior: reduced ? "auto" : "smooth" });
  }, [messages.length, pendingQuestion, threadId, partialAnswer]);

  const disabledReason = useMemo(() => {
    if (!canAsk) return statusExplanation(task);
    if (thread.isError) return "这条对话读不出来，换一条或新建一段再试";
    return null;
  }, [canAsk, task, thread.isError]);

  return (
    <div className={styles.panel}>
      <ThreadBar
        taskId={taskId}
        threads={items}
        threadId={threadId}
        contentRevision={task.content_revision}
        retentionHours={threads.data?.retention_hours}
        loadingList={threads.isPending && canAsk}
        onSelect={onSelect}
        onDeleted={onDeleted}
      />

      <MessageList
        ref={logRef}
        messages={messages}
        pendingQuestion={pendingQuestion}
        loading={thread.isPending && Boolean(threadId)}
        localModeIds={localModeIds}
        fallbackReasons={fallbackReasons}
        onOpenAI={onOpenAI}
        elapsed={elapsed}
        partialAnswer={partialAnswer}
        readOnly={readOnly}
        disabled={!canAsk || ask.pending}
        onSuggest={suggest}
        showStarters={canAsk && !readOnly}
        emptyHint={
          threads.isError ? (
            <p className={styles.inlineError}>
              对话记录读取失败：{describe(threads.error)}
              <Button size="sm" variant="ghost" onClick={() => void threads.refetch()}>
                重试
              </Button>
            </p>
          ) : thread.isError ? (
            <p className={styles.inlineError}>
              这条对话读不出来：{describe(thread.error)}
            </p>
          ) : undefined
        }
      />

      {readOnly && activeThread ? (
        <div className={styles.readOnly} role="status">
          <p className={styles.readOnlyTitle}>这段对话已转为只读</p>
          <p className={styles.readOnlyDetail}>
            {describeReadOnly(activeThread, task.content_revision)}
          </p>
          <Button size="sm" variant="primary" onClick={() => onSelect(null)}>
            新建一段对话
          </Button>
        </div>
      ) : (
        <Composer
          value={draft}
          onChange={setDraft}
          onSubmit={submit}
          pending={ask.pending}
          disabledReason={disabledReason}
          focusToken={focusToken}
          active={active}
          onCancel={() => controllerRef.current?.abort()}
        />
      )}
    </div>
  );
}

function describe(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "请稍后重试";
}
