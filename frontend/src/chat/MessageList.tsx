/**
 * 对话正文：空态、历史消息、乐观气泡、切换线程时的加载态。
 *
 * 保留老实现做对的那一件事——**乐观 UI**。按下发送的那一刻，用户气泡和一个
 * 「正在梳理…」的占位气泡立刻出现在列表末尾，请求失败时占位被移除。
 * 这是老详情页少数几处交互做得对的地方，重建不许退化成「按下去没反应，
 * 等十几秒后突然冒出一整段」。
 *
 * 修 B6（切换线程无加载态）：老实现从点下拉框到消息渲染之间是一片空白，
 * 用户分不清「在加载」和「这条对话本来就是空的」。这里在 `loading` 时给出
 * 三条骨架气泡，形状与真实气泡一致，切换完成时不会跳版。
 *
 * 修 K4（整份日志被读屏反复朗读）：老实现在 `#answer-list` 上同时挂
 * `role="log" + aria-live="polite" + tabindex=0`。这里只保留 `role="log"`
 * （它自带 polite）并显式声明 `aria-relevant="additions"`——只念新增的那一条，
 * 不重念整段历史；`aria-atomic="false"` 防止整份日志被当成一个整体重播。
 * `tabindex=0` 保留：这是一个可滚动区域，键盘用户需要能把焦点放进来滚动它。
 */
import { forwardRef, type ReactNode } from "react";

import { waitingMessage } from "./request";
import { Button } from "../components/Button";
import { Skeleton, SkeletonText } from "../components/Skeleton";
import { cx } from "../lib/cx";
import type { ChatMessage } from "../api/detail";
import { AnswerBody } from "./AnswerBody";
import styles from "./chat.module.css";

/** 开场推荐问题。沿用老实现那三条——它们不绑定任何产品定位，只是三种提问方式。 */
export const STARTER_PROMPTS = [
  "用 30 秒讲清这条视频的主线和最终结论",
  "视频里最重要的观点，分别用了什么证据支撑？",
  "如果我要把这条视频用到实际工作，第一步该做什么？",
] as const;

export interface MessageListProps {
  messages: readonly ChatMessage[];
  /** 正在等待回答的那一问。非空时列表尾部出现用户气泡 + 占位气泡。 */
  pendingQuestion: string | null;
  /** 切换线程的首次加载（B6）。 */
  loading: boolean;
  /** 本次会话里以「转录检索」而非 AI 回答的消息 id。服务端不持久化这个状态。 */
  localModeIds: ReadonlySet<string>;
  fallbackReasons: Record<string, string>;
  onOpenAI: () => void;
  elapsed: number;
  partialAnswer: string;
  /** 只读线程里追问按钮不可点——点了也发不出去。 */
  readOnly: boolean;
  disabled: boolean;
  onSuggest: (question: string) => void;
  /** 空态下方要不要给 starter prompts。任务还不能问答时不给。 */
  showStarters: boolean;
  emptyHint?: ReactNode | undefined;
}

export const MessageList = forwardRef<HTMLDivElement, MessageListProps>(function MessageList(
  {
    messages,
    pendingQuestion,
    loading,
    localModeIds,
    fallbackReasons,
    onOpenAI,
    elapsed,
    partialAnswer,
    readOnly,
    disabled,
    onSuggest,
    showStarters,
    emptyHint,
  },
  ref,
) {
  const empty = messages.length === 0 && pendingQuestion === null && !loading;

  return (
    <div
      ref={ref}
      className={styles.log}
      role="log"
      aria-relevant="additions"
      aria-atomic="false"
      aria-label="对话记录"
      tabIndex={0}
    >
      {loading ? <LoadingTurns /> : null}

      {empty ? (
        <div className={styles.welcome}>
          <span className={styles.welcomeKicker}>基于这条视频的转录</span>
          <h3 className={styles.welcomeTitle}>把视频里的内容问清楚</h3>
          <p className={styles.welcomeDetail}>
            回答只依据这条转录，会带上可点击的时间点；结论之后还会给 1-2 个值得接着想的问题。
          </p>
          {emptyHint}
          {showStarters ? (
            <div className={styles.starters}>
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className={styles.starter}
                  data-press="lift"
                  disabled={disabled}
                  onClick={() => onSuggest(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {messages.map((message, index) => (
        <Turn
          key={message.id ?? `m${index}`}
          message={message}
          fallbackReason={message.id ? fallbackReasons[message.id] : undefined}
          onOpenAI={onOpenAI}
          localMode={Boolean(message.id && localModeIds.has(message.id))}
          allowFollowups={!readOnly && !disabled}
          onSuggest={onSuggest}
        />
      ))}

      {pendingQuestion !== null ? (
        <>
          <article className={cx(styles.turn, styles.turnUser)}>
            <div className={styles.question}>{pendingQuestion}</div>
          </article>
          <article className={cx(styles.turn, styles.turnAssistant)} data-pending="true">
            <div className={styles.answerHead}>
              <span className={styles.answerWho}>AI 回答</span>
              <span className={styles.answerMode}>已用 {elapsed} 秒</span>
            </div>
            <div className={cx(styles.answer, styles.answerPending)}>
              <span className={styles.dots} aria-hidden="true">
                <i data-motion="essential" />
                <i data-motion="essential" />
                <i data-motion="essential" />
              </span>
              {partialAnswer ? <AnswerBody text={partialAnswer} /> : waitingMessage(elapsed)}
            </div>
          </article>
        </>
      ) : null}
    </div>
  );
});

function Turn({
  message,
  localMode,
  fallbackReason,
  onOpenAI,
  allowFollowups,
  onSuggest,
}: {
  message: ChatMessage;
  localMode: boolean;
  fallbackReason: string | undefined;
  onOpenAI: () => void;
  allowFollowups: boolean;
  onSuggest: (question: string) => void;
}) {
  if (message.role === "user") {
    return (
      <article className={cx(styles.turn, styles.turnUser)}>
        <div className={styles.question}>{message.content}</div>
      </article>
    );
  }

  const followups = (message.followups ?? []).filter((item) => item.trim()).slice(0, 2);
  return (
    <article className={cx(styles.turn, styles.turnAssistant)}>
      <div className={styles.answerHead}>
        <span className={styles.answerWho}>AI 回答</span>
        <span className={cx(styles.answerMode, localMode && styles.answerModeFallback)}>
          {localMode ? "转录检索 · 本次未用上 AI" : "基于视频转录"}
        </span>
      </div>
      {localMode ? <div className={styles.fallbackReason}>
        <span>{fallbackReason || "AI 暂不可用，已使用转录检索"}</span>
        <Button size="sm" onClick={onOpenAI}>去配置 AI</Button>
      </div> : null}
      <div className={styles.answer}>
        <AnswerBody text={message.content} />
      </div>
      {followups.length > 0 ? (
        <div className={styles.followups}>
          <span className={styles.followupLabel}>接着想一想</span>
          {followups.map((value) => (
            <button
              key={value}
              type="button"
              className={styles.followup}
              data-press="lift"
              disabled={!allowFollowups}
              onClick={() => onSuggest(value)}
            >
              {value}
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
}

/** 切换线程时的骨架。形状照着真实气泡来，切换完成不跳版。 */
function LoadingTurns() {
  return (
    <div className={styles.loadingTurns} aria-hidden="true">
      <article className={cx(styles.turn, styles.turnUser)}>
        <div className={styles.question}>
          <Skeleton width="9em" height="1em" />
        </div>
      </article>
      <article className={cx(styles.turn, styles.turnAssistant)}>
        <div className={styles.answerHead}>
          <Skeleton width="4em" height="0.9em" />
        </div>
        <div className={styles.answer}>
          <SkeletonText lines={3} />
        </div>
      </article>
      <article className={cx(styles.turn, styles.turnUser)}>
        <div className={styles.question}>
          <Skeleton width="6em" height="1em" />
        </div>
      </article>
    </div>
  );
}
