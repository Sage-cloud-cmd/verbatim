/**
 * 数据与空间。
 *
 * 三件事在这一屏说清楚：占用多少、留多久、怎么腾地方。
 *
 * 与老弹窗（static/data-space.js，已删除）的差异集中在**禁用态**：老代码把「正在请求」
 * 和「没有可清理的数据」揉进同一个 `disabled` 赋值里，于是摘要还没到达时
 * 「清理已过期」是可点的（点下去清 0 个），而任何一次没走到 finally 的异常都会
 * 把按钮永久卡死。这里两件事分开：可点与否只由摘要推导（storageState.ts），
 * 飞行中由那颗按钮自己的 loading 负责，并且认得出在飞的是哪一次清理——
 * 共用一个 pending 的话，点「删除全部已完成数据」时另一颗也会写着「清理中…」。
 *
 * 保存期限的单选是「改了立刻生效」，所以失败必须**回滚到上一次的摘要**——
 * 否则界面停在用户选的那一档，而服务器上还是旧值。
 */
import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Dialog } from "../components/Dialog";
import { Skeleton } from "../components/Skeleton";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import {
  cleanupStorage,
  fetchStorage,
  setRetentionDays,
  type CleanupMode,
  type StorageSummary,
} from "../api/storage";
import { invalidateWorkbench } from "../workbench/useTasks";
import {
  RETENTION_CHOICES,
  cleanupResultText,
  retentionSavedText,
  storageView,
} from "./storageState";
import styles from "./dialogs.module.css";

const CHOICE_NOTE: Record<number, string> = {
  7: "默认，占用最小",
  14: "多留一周，占用会增加",
};

export interface StorageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function StorageDialog({ open, onOpenChange }: StorageDialogProps) {
  const client = useQueryClient();
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [status, setStatus] = useState<{ text: string; kind: "info" | "ok" | "error" } | null>(null);
  /** 正在飞的是哪一次清理。null = 没有。只用来给对应的那颗按钮上 loading。 */
  const [cleaning, setCleaning] = useState<CleanupMode | null>(null);

  const load = useCallback((signal: AbortSignal) => {
    fetchStorage(signal)
      .then(setSummary)
      .catch((caught: unknown) => {
        if (signal.aborted) return;
        setStatus({ text: describeError(caught), kind: "error" });
      });
  }, []);

  useEffect(() => {
    if (!open) return;
    setStatus(null);
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [open, load]);

  const retention = useAsyncAction(
    async (days: number) => {
      const previous = summary;
      try {
        const next = await setRetentionDays(days);
        setSummary(next);
        setStatus({ text: retentionSavedText(days), kind: "ok" });
      } catch (caught) {
        // 回滚：界面不能停在一个服务器没有接受的值上。
        if (previous) setSummary(previous);
        setStatus({ text: describeError(caught), kind: "error" });
      }
    },
    { silent: true },
  );

  const runCleanup = useAsyncAction(
    async (mode: CleanupMode) => {
      // 哪一次清理在飞要分清楚：两颗按钮共用同一个 pending 的话，点「删除全部
      // 已完成数据」时另一颗会写着「清理中…」，看起来像是自己被点了。
      setCleaning(mode);
      try {
        const body = await cleanupStorage(mode);
        setSummary(body.storage);
        const outcome = cleanupResultText(body.result);
        setStatus({ text: outcome.text, kind: outcome.ok ? "ok" : "error" });
        // 任务列表和容量水位都变了，工作台那一份要重取。
        if (body.result.deleted.length > 0) invalidateWorkbench(client);
      } catch (caught) {
        setStatus({ text: describeError(caught), kind: "error" });
      } finally {
        setCleaning(null);
      }
    },
    { silent: true },
  );

  const view = summary ? storageView(summary) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="数据与空间"
      description="查看当前账号占用，并决定任务保留多久。"
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      }
    >
      {!summary || !view ? (
        <div className={styles.stack}>
          <Skeleton height={200} />
          {status ? (
            <p className={cx(styles.status, styles.statusError)} role="alert">
              {status.text}
            </p>
          ) : null}
        </div>
      ) : (
        <div className={styles.stack}>
          <div className={styles.total}>
            <span className={styles.totalLabel}>当前账号占用</span>
            <strong className={cx(styles.totalValue, "mono")}>{view.total}</strong>
            <span className={styles.totalCounts}>{view.counts}</span>
          </div>

          <dl className={styles.breakdown}>
            <div className={styles.breakdownItem}>
              <dt className={styles.breakdownTerm}>媒体与导出文件</dt>
              <dd className={cx(styles.breakdownValue, "mono")}>{view.files}</dd>
            </div>
            <div className={styles.breakdownItem}>
              {/* 「估算」这两个字必须留着：服务端是按字段字节数累加算出来的，
                  不是磁盘上量出来的（见 api/storage.ts 的说明）。 */}
              <dt className={styles.breakdownTerm}>转录与笔记（估算）</dt>
              <dd className={cx(styles.breakdownValue, "mono")}>{view.data}</dd>
            </div>
          </dl>

          <fieldset className={styles.fieldset}>
            <legend className={styles.legend}>自动保存期限</legend>
            <div className={styles.choices}>
              {RETENTION_CHOICES.map((days) => (
                <label
                  key={days}
                  className={cx(styles.choice, summary.retention_days === days && styles.choiceOn)}
                  data-press="lift"
                >
                  <input
                    type="radio"
                    name="retention-days"
                    value={days}
                    checked={summary.retention_days === days}
                    disabled={retention.pending}
                    onChange={() => {
                      if (summary.retention_days === days) return;
                      void retention.run(days);
                    }}
                  />
                  <span className={styles.choiceTitle}>{days} 天</span>
                  <span className={styles.choiceNote}>{CHOICE_NOTE[days]}</span>
                </label>
              ))}
            </div>
            <p className={styles.noteQuiet} style={{ marginTop: "var(--space-2)" }}>
              {view.expiry}
            </p>
          </fieldset>

          <div className={styles.actions}>
            <Button
              /* 禁用只由摘要推导；飞行中由 loading 表达，两者互不冒充。 */
              disabled={view.cleanupExpiredDisabled}
              loading={cleaning === "expired"}
              loadingLabel="清理中…"
              onClick={() => void runCleanup.run("expired")}
            >
              {view.cleanupExpiredLabel}
            </Button>
            <ConfirmAction
              label="删除全部已完成数据"
              confirmLabel="确认删除全部已完成数据？"
              variant="ghost"
              confirmVariant="danger"
              armDwellMs={400}
              timeout={6000}
              disabled={view.cleanupFinishedDisabled}
              loadingLabel="删除中…"
              onConfirm={() => runCleanup.run("finished")}
            />
          </div>

          <p className={styles.note}>
            此操作会删除全部已完成和失败的任务，进行中的任务会保留。
          </p>

          <p
            className={cx(
              styles.status,
              status?.kind === "ok" && styles.statusOk,
              status?.kind === "error" && styles.statusError,
            )}
            role={status?.kind === "error" ? "alert" : "status"}
            aria-live={status?.kind === "error" ? "assertive" : "polite"}
          >
            {status?.text ??
              "相同视频只复用保留期内的原任务，不会额外保存一份缓存。"}
          </p>
        </div>
      )}
    </Dialog>
  );
}
