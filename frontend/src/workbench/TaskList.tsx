/** 任务列表：区块头 + 分段筛选 + 行。三种非常态（加载 / 空 / 错误）都在这里。 */
import { useMemo, useRef } from "react";

import { Skeleton } from "../components/Skeleton";
import { cx } from "../lib/cx";
import type { TaskSummary } from "../api/tasks";
import { isSubmittingTask } from "./optimisticView";
import type { MediaLimits } from "./mediaDuration";
import { EmptyState } from "./EmptyState";
import { Segmented } from "./Segmented";
import { TaskRow } from "./TaskRow";
import { useFlipReorder } from "./useFlip";
import styles from "./workbench.module.css";

export type TaskFilter = "all" | "running" | "done" | "failed";

export function groupOf(task: TaskSummary): Exclude<TaskFilter, "all"> {
  if (task.status === "failed") return "failed";
  if (task.status === "success") return "done";
  return "running";
}

export interface TaskListProps {
  tasks: TaskSummary[] | undefined;
  /** 空态卡片里的上限文案要跟着服务端配置走，见 mediaDuration.mediaLimitsOf。 */
  limits: MediaLimits;
  loading: boolean;
  error: unknown;
  filter: TaskFilter;
  onFilterChange: (filter: TaskFilter) => void;
  /**
   * 播入场动画的那一批 id（首屏那一批），动画窗口过去之后传 null。
   *
   * 原来是一个布尔 `playEnter`，由一个 ref 在「拿到第一批数据」时算出来。
   * 那个 ref 在 effect 里被翻掉，而翻掉它的那次 effect 不会重渲染，于是布尔
   * 直到**下一次轮询**（2 秒后）才变成 false ——听起来像「动画播完了才关」，
   * 实际上是那次重渲染把 `data-enter` 从行上摘掉了，400ms 的入场动画只播了
   * 一帧多一点（实测 45ms）就被截断。改成一个冻结下来的 id 集合之后：
   * 首屏那几行从**第一帧**就带着 data-enter（不会像后补属性那样先闪一下），
   * 轮询回来的更新不影响它们，后面新插进来的行也不会被误播。
   */
  enterIds: ReadonlySet<string> | null;
  /** 刚提交出来的那一条，播「落下」。 */
  freshId: string | null;
  /** 重复提交时指过去的那一条：滚进视野并高亮。 */
  highlightId: string | null;
  tweenMs: number;
  /** 容量已满时的原因；透传给行内重试按钮，和提交按钮共用同一道闸。 */
  intakeBlocked: string | null;
  onRetry: (task: TaskSummary) => Promise<unknown>;
  onDelete: (task: TaskSummary) => Promise<unknown>;
  onRename: (task: TaskSummary, title: string) => Promise<unknown>;
  onReload: () => void;
  /** 媒体已被清理的失败行，主操作是「重新上传」。 */
  onReupload: () => void;
  /** 空态三张卡各自的去处。 */
  onFocusInput: () => void;
  onPickFile: () => void;
  onOpenExtension: () => void;
}

export function TaskList({
  limits,
  tasks,
  loading,
  error,
  filter,
  onFilterChange,
  enterIds,
  freshId,
  highlightId,
  tweenMs,
  intakeBlocked,
  onRetry,
  onDelete,
  onRename,
  onReload,
  onReupload,
  onFocusInput,
  onPickFile,
  onOpenExtension,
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
    () => (tasks ?? []).filter((task) => isSubmittingTask(task) || filter === "all" || groupOf(task) === filter),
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
        <EmptyState
          limits={limits}
          onFocusInput={onFocusInput}
          onPickFile={onPickFile}
          onOpenExtension={onOpenExtension}
        />
      ) : (
        <ul className={styles.tasks} ref={listRef}>
          {visible.map((task, index) => (
            <TaskRow
              key={task.id}
              task={task}
              index={index}
              enter={enterIds?.has(task.id) ?? false}
              fresh={task.id === freshId}
              highlight={task.id === highlightId}
              tweenMs={tweenMs}
              intakeBlocked={intakeBlocked}
              onRetry={onRetry}
              onDelete={onDelete}
              onRename={onRename}
              onReupload={onReupload}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
