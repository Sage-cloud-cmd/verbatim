/**
 * 一条任务。
 *
 * 这个组件是「不丝滑」的解药落点：它由 `key={task.id}` 复用同一个 DOM 节点，
 * 轮询回来只更新变化的属性（`--p`、状态、文案），于是
 *   · 进度条的 `transition:width` 真的会跑（老代码整表重画，这条过渡永远不执行）
 *   · 鼠标悬停与键盘焦点不会每 2 秒被打断
 * 所有操作在任何指针类型下都可见可点，绝不用 :hover 显形收纳。
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate } from "react-router";

import { taskPath } from "../app/navigation";

import { ConfirmAction } from "../components/ConfirmAction";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../components/DropdownMenu";
import { StatusBadge } from "../components/StatusBadge";
import { Tooltip } from "../components/Tooltip";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useEnterSubmit } from "../hooks/useEnterSubmit";
import { cx } from "../lib/cx";
import { focusWhenExposed } from "../lib/focus";
import type { TaskSummary } from "../api/tasks";
import { formatDuration, formatEta, formatWhen } from "./format";
import { MoreIcon, OpenIcon, RenameIcon, RetryIcon, TrashIcon } from "../design/icons";
import { needsReupload, platformOf } from "./platform";
import { RollingNumber } from "./RollingNumber";
import { StatusTile } from "./StatusTile";
import { isSubmittingTask } from "./optimisticView";
import styles from "./workbench.module.css";

const STATUS_TEXT: Record<TaskSummary["status"], string> = {
  pending: "排队中",
  processing: "转录中",
  success: "已完成",
  failed: "失败",
};

const TITLE_MAX = 180; // 与后端 normalize_task_title 一致

export interface TaskRowProps {
  task: TaskSummary;
  index: number;
  /** 首屏入场 stagger 只播一次；轮询回来的更新不再重播。 */
  enter: boolean;
  /** 提交后刚插进来的那一条，播「落下」。 */
  fresh: boolean;
  /**
   * 重复提交时被指出来的那一条：滚进视野 + 高亮一下。
   * 与 `fresh` 是两件事——它已经在列表里，不该再演一次入场动画。
   */
  highlight: boolean;
  /** 进度补间时长（毫秒）：必须等于真实数据到达的节拍，否则会出现静止期。 */
  tweenMs: number;
  /** 容量已满时的原因。重试和提交走同一道闸，满了就不该是可点的。 */
  intakeBlocked: string | null;
  onRetry: (task: TaskSummary) => Promise<unknown>;
  onDelete: (task: TaskSummary) => Promise<unknown>;
  onRename: (task: TaskSummary, title: string) => Promise<unknown>;
  /** 媒体已经不在服务器上的那种失败：唯一的出路是把文件再传一次。 */
  onReupload: () => void;
}

type RowMode = "idle" | "renaming" | "deleting";

export function TaskRow({
  task,
  index,
  enter,
  fresh,
  highlight,
  tweenMs,
  intakeBlocked,
  onRetry,
  onDelete,
  onRename,
  onReupload,
}: TaskRowProps) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<RowMode>("idle");
  const rowRef = useRef<HTMLLIElement | null>(null);

  /**
   * 把焦点还给本行那颗「⋯」。改名取消、删除撤防都要用它。
   *
   * `isConnected` 那道判断不是防御性代码：确认删除成功之后按钮失焦，
   * ConfirmAction 会顺手调一次 onDisarm，而那时这一行已经从列表里拿掉了。
   * 往一个游离节点上 focus 是个空操作，但它会**抢在**页面那边「焦点落到
   * 下一行」之前跑，把结果变成 <body>。
   */
  const focusRowMenu = () => {
    requestAnimationFrame(() => {
      const row = rowRef.current;
      if (!row?.isConnected) return;
      /* 只有在焦点确实无处可去（或者还留在本行里）的时候才接管。
         确认删除那条路上会撞车：页面已经把焦点交给了**下一行**的「⋯」，
         而那一下失焦会让 ConfirmAction 撤防、顺手调到这里；这一帧里本行
         可能还没被 React 摘掉（isConnected 仍是 true），于是焦点被抢回一个
         马上就要消失的行，最后掉回 <body>。真实浏览器里是间歇性的——
         取决于 React 提交与 rAF 的先后，两次跑可能一次对一次错。 */
      const active = document.activeElement;
      if (active && active !== document.body && !row.contains(active)) return;
      row.querySelector<HTMLButtonElement>("[data-row-menu]")?.focus();
    });
  };

  // 重复提交指过来的那一行：滚进视野。用 "nearest" 而不是 "center"——
  // 已经看得见的行不该因为一次提示就把整页滚动位置改掉。
  useEffect(() => {
    if (!highlight) return;
    rowRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [highlight]);
  const platform = platformOf(task);
  const detailHref = taskPath(task.id);
  const progress = Math.max(0, Math.min(100, Math.round(task.progress ?? 0)));

  const retry = useAsyncAction(async () => onRetry(task), {
    successMessage: "已重新排队",
  });

  const style = {
    "--i": index,
    "--p": task.status === "processing" ? progress / 100 : task.status === "success" ? 1 : 0,
    "--wb-tween": `${tweenMs}ms`,
  } as CSSProperties;

  // 临时行没有服务端 id，确认前不提供详情、删除等真实任务操作。
  if (isSubmittingTask(task)) return (
    <li className={styles.task} data-task-id={task.id} data-testid="task-row" aria-busy="true">
      <StatusTile shape={platform.shape} platformName={platform.name} />
      <div className={styles.taskBody} role="status">{task.title}</div>
    </li>
  );

  return (
    <li
      ref={rowRef}
      className={styles.task}
      /* 这一行是哪条任务。两个消费者：列表重排的 FLIP（useFlip）按它配对
         前后两次渲染的同一行；删除之后的焦点落点（WorkbenchPage 的
         focusAfterDelete）按它数出「下一行是谁」。不能用行内那颗「⋯」的
         data-row-menu 代替——正在确认删除的那一行已经把「⋯」换成了确认
         按钮，在它的序列里永远找不到自己。 */
      data-task-id={task.id}
      data-state={task.status}
      data-enter={enter ? "true" : undefined}
      data-fresh={fresh ? "true" : undefined}
      data-highlight={highlight ? "true" : undefined}
      data-testid="task-row"
      style={style}
    >
      <StatusTile shape={platform.shape} platformName={platform.name} />

      <div className={styles.taskBody}>
        {mode === "renaming" ? (
          <RenameForm
            task={task}
            onCancel={() => {
              setMode("idle");
              // Esc 之后输入框立刻卸载，焦点会掉回 <body>：键盘用户要从
              // 页首重新 Tab 一遍才能回到这一行。还给打开它的那颗「⋯」。
              focusRowMenu();
            }}
            onSubmit={async (title) => {
              await onRename(task, title);
              setMode("idle");
            }}
          />
        ) : (
          <Link className={cx(styles.taskTitle, styles.taskTitleLink)} to={detailHref}>
            {task.title}
          </Link>
        )}

        {task.status === "processing" ? (
          <div className={styles.progress}>
            <div
              className={styles.progressTrack}
              role="progressbar"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`转录进度 ${progress}%`}
            >
              <div className={styles.progressBar} data-testid="progress-bar" />
            </div>
            <div className={cx(styles.progressText, "mono")}>
              <b>
                <RollingNumber value={progress} durationMs={tweenMs} />%
              </b>
              <span>· {task.stage || formatEta(task.queue_eta_seconds) || "正在转录"}</span>
            </div>
          </div>
        ) : null}

        {/* 元信息整行等宽：时长、时间戳、队列位次都是会跳的数字，
            等宽让它们变化时不把后面的文字推来推去。 */}
        <div className={cx(styles.taskMeta, "mono")}>
          {/* 共享徽章。这一行原来是本页手抄的第二份实现（22px / 11px 图标 /
              另一套状态图形），与详情页顶栏那一枚长得不一样；现在两页同源，
              只有文案仍用本页的说法（「转录中」）。 */}
          <StatusBadge status={task.status} label={STATUS_TEXT[task.status]} />

          <Meta>
            <span className={platform.viaExtension ? styles.viaExtension : undefined}>
              {platform.viaExtension ? `${platform.name} · 扩展` : platform.name}
            </span>
          </Meta>

          {task.duration ? <Meta>{formatDuration(task.duration)}</Meta> : null}

          {/* 排队行必须回答「还要多久」。位次是服务端给的，ETA 只有在队列里
              每一条的时长都已知时才算得出来——算不出来的时候原来这里是**空白**，
              于是一条刚提交的任务在屏幕上只有「排队中」三个字，看不出它是在
              往前走还是卡住了。宁可写「预计时间待估算」，也不要留白。 */}
          {task.status === "pending" ? (
            <Meta>
              {task.attempts > 0 ? "重排 · " : ""}
              {task.queue_position ? `排在第 ${task.queue_position} 位 · ` : ""}
              {task.queue_duration_known && task.queue_eta_seconds
                ? formatEta(task.queue_eta_seconds)
                : "预计时间待估算"}
            </Meta>
          ) : null}

          {task.status === "failed" && task.error ? (
            <Meta>
              <span className={styles.failReason}>{task.error}</span>
            </Meta>
          ) : null}

          {/* 不能重试的原因必须是**可见文字**：禁用的按钮不可聚焦，
              tooltip 在触屏上也不出现，只写在 title 里等于没写。 */}
          {task.status === "failed" && !task.retryable && task.retry_block_reason ? (
            <Meta>{task.retry_block_reason}</Meta>
          ) : null}
          {/* 重试和提交共用同一道闸（队列 / 每人配额 / 磁盘），
              所以原因也直接用那一句，不要另写一个只提「队列」的版本——
              磁盘满的时候写「队列已满」是错的。 */}
          {task.status === "failed" && task.retryable && intakeBlocked ? (
            <Meta>现在不能重试：{intakeBlocked}</Meta>
          ) : null}

          <Meta>
            {task.status === "success"
              ? `${formatWhen(task.completed_at ?? task.updated_at)} 完成`
              : `${formatWhen(task.created_at)} 提交`}
          </Meta>
        </div>
      </div>

      {mode === "deleting" ? (
        <div className={styles.rowActions}>
          <ConfirmAction
            label="删除任务"
            confirmLabel="确认删除？"
            size="sm"
            autoArm
            onDisarm={() => {
              setMode("idle");
              focusRowMenu();
            }}
            onConfirm={() => onDelete(task)}
            /* 成功提示由 onDelete 自己发（它要带一颗「撤销」），
               这里再发一条就会同时弹两张卡说同一件事。 */
          />
        </div>
      ) : (
        <div className={styles.rowActions}>
          <PrimaryRowAction
            task={task}
            detailHref={detailHref}
            retryPending={retry.pending}
            intakeBlocked={intakeBlocked}
            onRetry={() => void retry.run()}
            onReupload={onReupload}
          />
          <DropdownMenu
            align="end"
            trigger={
              <button
                type="button"
                className={styles.iconButton}
                /* 删除一行之后焦点要落到**下一行**的这颗按钮上，而下一行是
                   另一个组件实例。跨组件传 ref 会让每一行都背上一个它自己
                   用不到的回调；这里用一个稳定的属性做寻址，删除时按文档
                   顺序找下一个即可（见 WorkbenchPage 的 focusAfterDelete）。 */
                data-row-menu={task.id}
                aria-label={`${task.title} 的更多操作`}
              >
                <MoreIcon />
              </button>
            }
          >
            <DropdownMenuItem onSelect={() => void navigate(detailHref)}>
              <OpenIcon size={16} />
              打开详情页
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setMode("renaming")}>
              <RenameIcon size={16} />
              重命名
            </DropdownMenuItem>
            {task.status === "failed" ? (
              <DropdownMenuItem
                disabled={!task.retryable || intakeBlocked !== null}
                onSelect={() => void retry.run()}
              >
                <RetryIcon size={16} />
                {task.retryable && intakeBlocked === null ? "重新转录" : "现在不能重试"}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem danger onSelect={() => setMode("deleting")}>
              <TrashIcon size={16} />
              删除任务
            </DropdownMenuItem>
          </DropdownMenu>
        </div>
      )}
    </li>
  );
}

function Meta({ children }: { children: React.ReactNode }) {
  return (
    <>
      <span className={styles.metaDot} aria-hidden="true">
        ·
      </span>
      <span>{children}</span>
    </>
  );
}

/**
 * 行主操作。
 *
 * 失败行的「重试」是否可点，完全按服务端给的 `retryable` 判定
 * （见 domain/task_retry.py）。老前端自己抄了一半条件、漏判「媒体文件是否还在」，
 * 于是按钮能点但必然 409。这里不可点时还要把原因说出来，
 * 而且不能只放在 title 里——触屏看不到 title，所以同时写进 aria-label。
 */
function PrimaryRowAction({
  task,
  detailHref,
  retryPending,
  intakeBlocked,
  onRetry,
  onReupload,
}: {
  task: TaskSummary;
  detailHref: string;
  retryPending: boolean;
  intakeBlocked: string | null;
  onRetry: () => void;
  onReupload: () => void;
}) {
  if (task.status !== "failed") {
    return (
      <Link className={styles.rowButton} data-press="lift" to={detailHref}>
        {task.status === "success" ? "查看文稿" : "查看详情"}
      </Link>
    );
  }

  /* 媒体已经被清理掉的上传任务：重试这条路是**永远**走不通的，服务端每次
     都会 409。给它一颗禁用的「重试」再配一句解释，等于让用户面对一个死按钮
     读一段说明。真正的出路只有一条——把文件再传一次，所以主操作直接换成它。 */
  if (needsReupload(task)) {
    return (
      <button
        type="button"
        className={cx(styles.rowButton, styles.retryButton)}
        data-press="lift"
        data-testid="row-reupload"
        onClick={onReupload}
      >
        <RetryIcon size={13} />
        重新上传
      </button>
    );
  }

  // 两种「现在不能重试」：任务本身不允许（媒体没了、导入的字幕…），
  // 或者容量满了。后者是暂时的，文案要说清楚是「等一个跑完」而不是「不能重试」。
  const reason = !task.retryable ? (task.retry_block_reason ?? "") : (intakeBlocked ?? "");
  const usable = task.retryable && intakeBlocked === null;
  const button = (
    <button
      type="button"
      className={cx(styles.rowButton, styles.retryButton)}
      data-press="lift"
      disabled={!usable || retryPending}
      aria-busy={retryPending || undefined}
      aria-label={usable ? "重试" : `现在不能重试：${reason}`}
      onClick={onRetry}
    >
      <RetryIcon size={13} />
      {retryPending ? "提交中" : "重试"}
    </button>
  );

  if (usable) return button;
  // 禁用的按钮收不到指针事件，Tooltip 需要一个能接事件的包装元素。
  return (
    <Tooltip content={reason}>
      <span style={{ display: "inline-flex" }}>{button}</span>
    </Tooltip>
  );
}

function RenameForm({
  task,
  onCancel,
  onSubmit,
}: {
  task: TaskSummary;
  onCancel: () => void;
  onSubmit: (title: string) => Promise<void>;
}) {
  const [value, setValue] = useState(task.title);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 等菜单的关闭动画跑完、页面主体不再挂 aria-hidden 之后再聚焦，
  // 否则焦点会落在一块「对辅助技术隐藏」的区域里（见 lib/focus.ts 的说明）。
  useEffect(
    () => focusWhenExposed(() => inputRef.current, (node) => (node as HTMLInputElement).select()),
    [],
  );

  const action = useAsyncAction(
    async () => {
      const title = value.trim();
      if (!title) throw new Error("名称不能为空");
      if (title.length > TITLE_MAX) throw new Error(`名称不能超过 ${TITLE_MAX} 个字符`);
      await onSubmit(title);
    },
    {
      silent: true,
      onError: (caught) => {
        setError(caught instanceof Error ? caught.message : "改名失败");
        inputRef.current?.focus();
        inputRef.current?.select();
      },
    },
  );

  const submitHandlers = useEnterSubmit(() => void action.run());

  return (
    <div>
      <div className={styles.renameForm}>
        <input
          ref={inputRef}
          className={styles.renameInput}
          value={value}
          disabled={action.pending}
          aria-label="任务名称"
          aria-invalid={error ? true : undefined}
          maxLength={TITLE_MAX}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
              return;
            }
            submitHandlers.onKeyDown(event);
          }}
          onCompositionStart={submitHandlers.onCompositionStart}
          onCompositionEnd={submitHandlers.onCompositionEnd}
        />
        <button
          type="button"
          className={styles.rowButton}
          data-press="lift"
          disabled={action.pending}
          onClick={() => void action.run()}
        >
          {action.pending ? "保存中" : "保存"}
        </button>
        <button
          type="button"
          className={styles.rowButton}
          data-press="lift"
          disabled={action.pending}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
      {error ? (
        <div className={styles.renameError} role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}
