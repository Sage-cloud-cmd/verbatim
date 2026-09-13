/**
 * 对话线程的控制条：切换 / 新建 / 导出 / 删除。
 *
 * 这里修掉三条审计缺陷，每一条都值得写清楚为什么：
 *
 * **A8 · 删除没有 in-flight 保护**：老实现 `window.confirm` 之后直接
 * `await api(DELETE)`，这期间按钮还能点，连点会发出多个 DELETE。
 * 新版删除走 `ConfirmAction`（内部是 `useAsyncAction`，用 ref 做同步互斥闸），
 * 连点在第二次进入 `run` 时就被挡在函数入口，根本发不出第二个请求。
 *
 * **C · 禁 confirm/prompt/alert**：删除是从 ⋯ 菜单选进来的，那一次点击已经
 * 表达了意图，所以行内确认用 `autoArm`——不是少一道确认，是把已经发生的
 * 那一次算进来。撤防的全部保护（4 秒倒计时、Esc、失焦、点外部）一条不减。
 *
 * **I2 · 导出「假成功」**：老实现建一个 `<a download>` 点一下就无条件弹绿色
 * 成功 toast，401/404/500 时用户看到的仍然是「导出成功」。新版走
 * `downloadConversation` → `download()`：先把响应取回来验状态码，失败会抛错，
 * 成功 toast 由 `useAsyncAction` 在 resolve 之后才发。
 *
 * 另外：所有控件都是常驻可见的（不靠 hover 显形），按钮走 Button 的 sm 档，
 * 命中区 ≥32×32，粗指针下 ≥44×44。
 */
import { useState } from "react";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { Spinner } from "../components/Spinner";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { deleteConversation, downloadConversation, type ChatThread } from "../api/detail";
import { ChevronDownIcon, DownloadIcon, MoreIcon, TrashIcon } from "../design/icons";
import { cx } from "../lib/cx";
import { describeRetention, threadLabel, threadReadOnly } from "./threads";
import styles from "./chat.module.css";

const NEW_VALUE = "__new__";

export interface ThreadBarProps {
  taskId: string;
  threads: readonly ChatThread[];
  threadId: string | null;
  contentRevision: number | null | undefined;
  retentionHours: number | null | undefined;
  /** 线程列表首次加载中。切换器要说「正在读取」，不要装作一条都没有。 */
  loadingList: boolean;
  onSelect: (threadId: string | null) => void;
  /** 删除成功后由调用方把选中项换成 nextId（本地摘除，不等列表刷新）。 */
  onDeleted: (deletedId: string) => string | null;
}

export function ThreadBar({
  taskId,
  threads,
  threadId,
  contentRevision,
  retentionHours,
  loadingList,
  onSelect,
  onDeleted,
}: ThreadBarProps) {
  const [confirming, setConfirming] = useState(false);
  const active = threads.find((item) => item.id === threadId) ?? null;
  const readOnly = threadReadOnly(active, contentRevision);

  const exportAction = useAsyncAction(
    async () => {
      if (!threadId) throw new Error("还没有可导出的对话");
      await downloadConversation(taskId, threadId);
    },
    { successMessage: "对话已导出为 Markdown" },
  );

  const triggerLabel = active
    ? active.title || "未命名对话"
    : loadingList
      ? "正在读取对话记录…"
      : "新对话";

  return (
    <div className={styles.threadBar}>
      <div className={styles.threadRow}>
        <DropdownMenu
          align="start"
          trigger={
            <button
              type="button"
              className={styles.threadTrigger}
              data-press="lift"
              aria-label={`当前对话：${triggerLabel}。切换或新建对话`}
            >
              {loadingList && !active ? <Spinner size={14} /> : null}
              <span className={styles.threadTriggerText}>{triggerLabel}</span>
              {active?.message_count ? (
                <span className={cx(styles.threadRounds, "mono")}>
                  {Math.ceil(active.message_count / 2)} 轮
                </span>
              ) : null}
              <ChevronDownIcon size={14} />
            </button>
          }
        >
          <div className={styles.threadMenuScroll}>
            <DropdownMenuRadioGroup
              value={threadId ?? NEW_VALUE}
              onValueChange={(next) => onSelect(next === NEW_VALUE ? null : next)}
            >
              <DropdownMenuRadioItem value={NEW_VALUE}>开始一段新对话</DropdownMenuRadioItem>
              {threads.map((thread) => (
                <DropdownMenuRadioItem key={thread.id} value={thread.id}>
                  {threadLabel(thread, contentRevision)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </div>
        </DropdownMenu>

        <div className={styles.threadActions}>
          {confirming && threadId ? (
            <ConfirmAction
              label="删除对话"
              confirmLabel="确认删除？"
              size="sm"
              autoArm
              onDisarm={() => setConfirming(false)}
              onConfirm={async () => {
                await deleteConversation(taskId, threadId);
                onSelect(onDeleted(threadId));
                setConfirming(false);
              }}
              actionOptions={{ successMessage: "对话已删除" }}
            />
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                className={styles.threadAction}
                onClick={() => onSelect(null)}
                disabled={threadId === null}
              >
                <span aria-hidden="true">＋</span>
                <span className={styles.wideOnly}>新对话</span>
                <span className={styles.srOnly}>新建对话</span>
              </Button>
              <DropdownMenu
                align="end"
                trigger={
                  <button
                    type="button"
                    className={styles.threadMore}
                    data-press="lift"
                    aria-label="当前对话的更多操作"
                    disabled={!threadId}
                  >
                    <MoreIcon size={16} />
                  </button>
                }
              >
                <DropdownMenuItem
                  disabled={!threadId || exportAction.pending}
                  onSelect={(event) => {
                    // 不让菜单在下载还没验完状态码时就关掉，用户会以为已经完成。
                    event.preventDefault();
                    void exportAction.run();
                  }}
                >
                  <DownloadIcon size={15} />
                  {exportAction.pending ? "正在导出…" : "导出对话 Markdown"}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem danger disabled={!threadId} onSelect={() => setConfirming(true)}>
                  <TrashIcon size={15} />
                  删除对话
                </DropdownMenuItem>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>

      <p className={cx(styles.threadNote, active?.expires_soon && styles.threadNoteWarn)}>
        {readOnly ? "这段对话已转为只读，仍可查看和导出" : describeRetention(active, retentionHours)}
      </p>
    </div>
  );
}
