/**
 * 新建转录：**一个**统一输入框。
 *
 * v3 把老代码的 4 个页签（视频或音频 / 公开链接 / 录制声音 / 粘贴字幕）收成一处：
 * 粘贴链接或把文件拖进来都走这里，由输入内容决定走哪条路。
 *
 * 两条硬约束在提交之前就说清楚，不让用户点了才报错：
 *   1. 服务端只接受 B 站链接（抖音 / 小鹅通 / YouTube 一律 400，必须走扩展）
 *   2. 单文件 ≤ 4 GiB、时长 ≤ 60 分钟（时长在**上传之前**就读元数据判定）
 * 容量水位（进行中 x/3 · 队列 y/10）就贴在提交按钮旁边，满了按钮直接禁用并说明原因。
 *
 * 这一版补的是「提示要有出路」：说明文字本身没错，但它们过去全是死胡同——
 * 抖音链接、空表单、提交成功，屏幕上都没有任何可以点的下一步。现在每一条
 * 都带着它对应的动作（粘贴字幕 / 选择文件 / 打开任务），而且都在拇指够得着
 * 的位置，不需要先把输入框清空再去顶栏找菜单。
 */
import { useEffect, useRef, useState, type DragEvent, type RefObject } from "react";
import { useNavigate } from "react-router";

import { taskPath } from "../app/navigation";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "../components/Button";
import { useToast } from "../components/Toast";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useEnterSubmit } from "../hooks/useEnterSubmit";
import { cx } from "../lib/cx";
import { DUPLICATE_TASK_ACTION, DUPLICATE_TASK_TITLE, submitUrl } from "../api/tasks";
import { describeBytesLimit, describeMinutesLimit, mediaLimitsOf } from "./mediaDuration";
import type { CapacitySnapshot, CreatedKind, TaskSummary } from "./useTasks";
import { insertTaskAtTop, optimisticTask } from "./useTasks";
import { intakeBlockReason } from "./capacity";
import { useUpload } from "./useUpload";
import { ArrowRightIcon, BlockIcon, LinkIcon, UploadIcon } from "../design/icons";
import { detect, type DetectedAction } from "./platform";
import type { WorkbenchDialog } from "./TopBar";
import styles from "./workbench.module.css";

/**
 * 页面能对输入框做的三件事。
 *
 * 用命令式句柄而不是把文本状态提上去：`/` 快捷键、页面级粘贴、删除后的焦点
 * 兜底、空态卡片、提示里的「选择文件」——五处都只是想「让输入框做一件事」，
 * 把 value 提到 WorkbenchPage 会让每一次敲键盘都重渲染整张任务列表。
 */
export interface ComposerHandle {
  focus: () => void;
  /** 把文本灌进输入框并聚焦（页面级粘贴走这条）。 */
  fill: (text: string) => void;
  /** 打开系统文件选择器。 */
  pickFile: () => void;
}

export interface ComposerProps {
  /** 请求发出就显示占位；成功或失败时清除，由响应决定最终任务身份。 */
  onSubmitting: (task: TaskSummary | null) => void;
  capacity: CapacitySnapshot | undefined;
  onCreated: (taskId: string, kind?: CreatedKind) => void;
  /** 页面持有的句柄；挂载后由这里填上。 */
  handleRef?: RefObject<ComposerHandle | null> | undefined;
  /** 打开五个弹窗之一（提示里的「粘贴字幕」用得到）。 */
  onOpenDialog?: ((dialog: WorkbenchDialog) => void) | undefined;
  /**
   * 自动聚焦。真值时聚焦一次——页面刚加载、以及列表变空的时候。
   * 列表里已经有东西的时候不抢焦点：那时用户多半是来读的，不是来提交的。
   */
  autoFocus?: boolean | undefined;
}

export function Composer({
  onSubmitting,
  capacity,
  onCreated,
  handleRef,
  onOpenDialog,
  autoFocus,
}: ComposerProps) {
  const navigate = useNavigate();
  const [value, setValue] = useState("");
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const toast = useToast();
  const client = useQueryClient();

  const detected = detect(value);
  const capacityReason = intakeBlockReason(capacity);

  // 上传这条路（容量预检 / 时长预检 / 进度 / 取消 / 反馈）与录音弹窗共用同一个 hook。
  const limits = mediaLimitsOf(capacity);
  const { upload, busy, startUpload, cancel } = useUpload({ capacityReason, limits, onCreated });

  const pickFile = () => fileInputRef.current?.click();

  // 句柄在每次渲染后刷新：里面闭包引用了 setValue / fileInputRef，
  // 都是稳定的，所以这三个函数的行为不会随渲染漂移。
  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = {
      focus: () => inputRef.current?.focus(),
      fill: (text: string) => {
        setValue(text);
        inputRef.current?.focus();
      },
      pickFile: () => fileInputRef.current?.click(),
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);

  // 只在「真值」这一侧聚焦：从 true 掉回 false 不做任何事，
  // 否则列表第一次拿到数据时会把焦点从用户正在打字的地方抢走。
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  const submit = useAsyncAction(
    async () => {
      onSubmitting(optimisticTask({
        // 非安全上下文（局域网 http 访问）下 randomUUID 是 undefined，
        // 兜底与 api/detail.ts 的 newTranslationGeneration 保持一致。
        id: `local-submit:${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`}`,
        title: "正在提交 B 站链接…",
        source_type: "bilibili",
        stage: "等待服务器确认",
      }));
      try {
        const result = await submitUrl(value.trim());
        setValue("");
        return result;
      } finally {
        // 只撤掉本次占位；失败不能回滚整份列表，期间可能已有轮询更新。
        onSubmitting(null);
      }
    },
    {
      onSuccess: (result) => {
        const href = taskPath(result.id);
        if (result.duplicate) {
          // 重复不是错误，也不该是死路：把原任务指出来，并且**滚到它那一行**
          // （由 onCreated 的 "duplicate" 分支负责），而不是只弹一句话。
          toast.show({
            title: DUPLICATE_TASK_TITLE,
            description: result.message ?? "已经提交过了，没有重复建任务",
            variant: "info",
            action: {
              label: DUPLICATE_TASK_ACTION,
              onClick: () => void navigate(href),
            },
          });
          onCreated(result.id, "duplicate");
        } else {
          // 乐观插入：这一行立刻出现，不等下一次列表请求。
          insertTaskAtTop(client, optimisticTask(result));
          toast.show({
            title: "已加入转录队列",
            description: result.title,
            variant: "success",
            action: {
              label: "打开任务",
              onClick: () => void navigate(href),
            },
          });
          onCreated(result.id, "new");
        }
        // 回车提交时焦点本来就没离开输入框；鼠标点按钮提交之后焦点留在
        // 那颗按钮上，下一条链接得先用鼠标点回输入框。两条路径统一。
        inputRef.current?.focus();
      },
    },
  );

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files.item(0);
    if (file) void startUpload(file);
  };

  const empty = value.trim() === "";
  const canSubmit = detected.submittable && !capacityReason && !busy;
  // 输入框还空着时按钮**不置灰**：它是这一屏的主视觉，一进页面就是死的很难看，
  // 而且「你还没输入」这件事用一句话说比用一个灰按钮说清楚得多。
  // 真正会禁用的只有两种：容量已满，或者输入的内容确实提交不了（比如抖音链接）。
  const blocked = capacityReason !== null || busy || (!empty && !detected.submittable);
  const submitHandlers = useEnterSubmit(() => {
    if (canSubmit) void submit.run();
  });

  const press = () => {
    if (empty) {
      inputRef.current?.focus();
      // 「先粘贴一个链接」在没有链接可粘的时候是一句废话。给它一条真的出路：
      // 点一下就打开文件选择器。
      toast.show({
        title: "先粘贴一个 B 站链接",
        description: "本地的音视频文件直接选文件上传",
        variant: "info",
        action: { label: "选择文件", onClick: pickFile },
      });
      return;
    }
    if (canSubmit) void submit.run();
  };

  // 容量满优先：它挡住的是所有提交路径，比「这个链接不行」更根本。
  const disabledReason = capacityReason ?? (value.trim() ? detected.reason : undefined) ?? null;
  // 提示与阻塞说明在**同一行**里互斥出现，不叠成两行——
  // 叠起来一是把列表往下推（实测 CLS 0.054），二是同一件事被说两遍。
  const noticeActions: DetectedAction[] = capacityReason
    ? []
    : (detected.actions ?? []);

  return (
    <section
      className={styles.composer}
      data-dragging={dragging ? "true" : undefined}
      aria-label="新建转录"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className={styles.composerRow}>
        <div className={styles.field}>
          <LinkIcon size={18} className={styles.fieldIcon} />
          <input
            ref={inputRef}
            type="text"
            value={value}
            disabled={busy}
            data-composer-input=""
            placeholder="粘贴视频链接，或拖入文件"
            aria-label="视频链接"
            aria-describedby={disabledReason ? "composer-block" : "composer-hint"}
            aria-invalid={detected.reason && value.trim() ? true : undefined}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={submitHandlers.onKeyDown}
            onCompositionStart={submitHandlers.onCompositionStart}
            onCompositionEnd={submitHandlers.onCompositionEnd}
          />
          <button
            type="button"
            className={styles.attach}
            disabled={busy}
            onClick={pickFile}
          >
            <UploadIcon size={15} />
            选择文件
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,video/*"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              // 清空 value，否则连续选同一个文件不会再触发 change。
              event.target.value = "";
              if (file) void startUpload(file);
            }}
          />
        </div>
        {/* 墨色主按钮。变体状态机在 components/Button，这里只加这一屏的几何。 */}
        <Button
          variant="primary"
          size="lg"
          className={styles.primaryAction}
          loading={submit.pending}
          loadingLabel="正在创建"
          disabled={blocked}
          aria-describedby={disabledReason ? "composer-block" : undefined}
          onClick={press}
        >
          开始转录
          <ArrowRightIcon size={16} />
        </Button>
      </div>

      {upload ? (
        <div className={styles.uploadBar} role="status">
          <span className={styles.uploadName}>{upload.name}</span>
          <div
            className={styles.uploadTrack}
            role="progressbar"
            aria-valuenow={Math.round(upload.ratio * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="上传进度"
          >
            <div
              className={styles.uploadFill}
              style={{ "--p": upload.ratio } as React.CSSProperties}
            />
          </div>
          <span className={cx(styles.uploadPercent, "mono")}>
            {Math.round(upload.ratio * 100)}%
          </span>
          {/* 老代码没有取消入口，XHR 也没有 abort：传到一半只能刷新页面。 */}
          <button
            type="button"
            className={styles.rowButton}
            data-press="lift"
            onClick={cancel}
          >
            取消上传
          </button>
        </div>
      ) : null}

      <div className={styles.composerFoot}>
        {/* 提示与阻塞说明共用这一格，高度也一样（见 .hint / .blockNotice 的
            min-height）：切换时下面的列表一个像素都不动。 */}
        {disabledReason ? (
          <p className={styles.blockNotice} id="composer-block" role="status">
            <span className={styles.blockNoticeText}>
              <BlockIcon size={14} />
              {disabledReason}
            </span>
            {noticeActions.length > 0 ? (
              <span className={styles.blockNoticeActions}>
                {noticeActions.includes("paste") && onOpenDialog ? (
                  <button
                    type="button"
                    className={styles.noticeButton}
                    data-press="lift"
                    onClick={() => onOpenDialog("paste")}
                  >
                    粘贴字幕
                  </button>
                ) : null}
                {noticeActions.includes("file") ? (
                  <button
                    type="button"
                    className={styles.noticeButton}
                    data-press="lift"
                    onClick={pickFile}
                  >
                    选择文件
                  </button>
                ) : null}
                {noticeActions.includes("extension") && onOpenDialog ? (
                  <button
                    type="button"
                    className={styles.noticeButton}
                    data-press="lift"
                    onClick={() => onOpenDialog("extension")}
                  >
                    浏览器扩展
                  </button>
                ) : null}
              </span>
            ) : null}
          </p>
        ) : (
          <div
            className={cx(styles.hint, detected.submittable ? styles.hintOk : undefined)}
            id="composer-hint"
          >
            {detected.submittable ? (
              detected.label
            ) : (
              <>
                <b>B 站链接</b>可直接提交；抖音 / 小鹅通 / YouTube 需通过浏览器扩展提交 · 单文件 ≤{" "}
                {describeBytesLimit(limits.bytes)} · 时长 ≤ {describeMinutesLimit(limits.seconds)}
              </>
            )}
          </div>
        )}
        <Capacity capacity={capacity} reason={capacityReason} />
      </div>
    </section>
  );
}

function Capacity({
  capacity,
  reason,
}: {
  capacity: CapacitySnapshot | undefined;
  reason: string | null;
}) {
  // 水位是一枚等宽计数药丸：四个数字都会跳，等宽让它们变化时不推动版面。
  // 上一版在数字前面还挂着一排小圆点做冗余，粗野语言下删掉了——
  // 药丸本身已经是一块被描边框住的面，点阵只是把同一件事又说了一遍。
  if (!capacity) return <div className={cx(styles.capacity, "mono")}>容量读取中…</div>;
  return (
    <div className={cx(styles.capacity, "mono")} data-blocked={reason ? "true" : undefined}>
      进行中 {capacity.active_mine} / {capacity.per_user_limit} · 队列 {capacity.active_total} /{" "}
      {capacity.queue_limit}
    </div>
  );
}
