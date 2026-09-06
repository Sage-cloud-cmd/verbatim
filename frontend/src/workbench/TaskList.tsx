/** 任务列表：区块头 + 分段筛选 + 行。三种非常态（加载 / 空 / 错误）都在这里。 */
import { useMemo, useRef } from "react";

import { Skeleton } from "../components/Skeleton";
import { cx } from "../lib/cx";
import type { TaskSummary } from "../api/tasks";
import { EmptyState } from "./EmptyState";
import { Segmented } from "./Segmented";
import { TaskRow } from "./TaskRow";
import { useFlipReorder } from "./useFlip";
import styles from "./workbench.module.css";

export type TaskFilter = "all" | "running" | "done" | "failed";

function groupOf(task: TaskSummary): Exclude<TaskFilter, "all"> {
  if (task.status === "failed") return "failed";
  if (task.status === "success") return "done";
  return "running";
}

export interface TaskListProps {
  tasks: TaskSummary[] | undefined;
  loading: boolean;
  error: unknown;
  filter: TaskFilter;
  onFilterChange: (filter: TaskFilter) => void;
  /** 首屏入场只播一次；轮询回来不再重播。 */
  playEnter: boolean;
  /** 刚提交出来的那一条，播「落下」。 */
  freshId: string | null;
  tweenMs: number;
  /** 容量已满时的原因；透传给行内重试按钮，和提交按钮共用同一道闸。 */
  intakeBlocked: string | null;
  onRetry: (task: TaskSummary) => Promise<unknown>;
  onDelete: (task: TaskSummary) => Promise<unknown>;
  onRename: (task: TaskSummary, title: string) => Promise<unknown>;
  onReload: () => void;
}

export function TaskList({
  tasks,
  loading,
  error,
  filter,
  onFilterChange,
  playEnter,
  freshId,
  tweenMs,
  intakeBlocked,
  onRetry,
  onDelete,
  onRename,
  onReload,
}: TaskListProps) {
  const listRef = useRef<HTMLUListElement | null>(null);

  const counts = useMemo(() => {
    const base = { all: 0, running: 0, done: 0, failed: 0 };
    for (const task of tasks ?? []) {
      base.all += 1;
      base[groupOf(task)] += 1;
    }
    return base;
  }, [tasks]);

  const visible = useMemo(
    () => (tasks ?? []).filter((task) => filter === "all" || groupOf(task) === filter),
    [tasks, filter],
  );

  // FLIP 的触发信号：筛选值 + 可见任务的 id 序列。任一改变就做一次平滑重排。
  useFlipReorder(listRef, `${filter}|${visible.map((task) => task.id).join(",")}`);

  return (
    <section aria-labelledby="task-list-title">
      <div className={styles.sectionHead}>
        {/* 这一屏的主标题。原来是 <h2>，于是整页没有 h1、标题层级从 2 起跳，
            而详情页是有 h1 的——同一套壳，两页的层级不该不一样。
            样式挂在类上，改标签不动任何像素。 */}
        <h1 className={styles.sectionTitle} id="task-list-title">
          我的转录
        </h1>
        {tasks ? (
          <span className={cx(styles.sectionCount, "mono")}>共 {counts.all} 条</span>
        ) : null}
        <div className={styles.grow} />
        {tasks && counts.all > 0 ? (
          <Segmented
            ariaLabel="按状态筛选任务"
            value={filter}
            onChange={onFilterChange}
            options={[
              { value: "all", label: "全部", count: counts.all },
              { value: "running", label: "进行中", count: counts.running },
              { value: "done", label: "已完成", count: counts.done },
              { value: "failed", label: "失败", count: counts.failed },
            ]}
          />
        ) : null}
      </div>

      {error && !tasks ? (
        <div className={styles.errorPanel} role="alert">
          <div>
            <h3>没能读到任务列表</h3>
            <p>{error instanceof Error ? error.message : "请求失败，请稍后重试"}</p>
            <div className={styles.errorActions}>
              <button
                type="button"
                className={styles.rowButton}
                data-press="lift"
                onClick={onReload}
              >
                重新加载
              </button>
            </div>
          </div>
        </div>
      ) : loading && !tasks ? (
        <div className={styles.skeletonList} aria-busy="true" aria-label="正在加载任务">
          {[62, 48, 70, 55].map((width, index) => (
            <div className={styles.skeletonRow} key={index}>
              <Skeleton shape="block" width={44} height={44} className={styles.skeletonTile} />
              <span className={styles.skeletonLines}>
                <Skeleton height={14} width={`${width}%`} />
                <Skeleton height={10} width={`${100 - width + 20}%`} />
              </span>
              <Skeleton height={30} />
            </div>
          ))}
        </div>
      ) : counts.all === 0 ? (
        <EmptyState />
      ) : (
        <ul className={styles.tasks} ref={listRef}>
          {visible.map((task, index) => (
            <TaskRow
              key={task.id}
              task={task}
              index={index}
              enter={playEnter}
              fresh={task.id === freshId}
              tweenMs={tweenMs}
              intakeBlocked={intakeBlocked}
              onRetry={onRetry}
              onDelete={onDelete}
              onRename={onRename}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
