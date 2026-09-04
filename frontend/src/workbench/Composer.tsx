/**
 * 新建转录：**一个**统一输入框。
 *
 * v3 把老代码的 4 个页签（视频或音频 / 公开链接 / 录制声音 / 粘贴字幕）收成一处：
 * 粘贴链接或把文件拖进来都走这里，由输入内容决定走哪条路。
 *
 * 两条硬约束在提交之前就说清楚，不让用户点了才报错：
 *   1. 服务端只接受 B 站链接（抖音 / 小鹅通 / YouTube 一律 400，必须走扩展）
 *   2. 单文件 ≤ 4 GiB、时长 ≤ 60 分钟
 * 容量水位（进行中 x/3 · 队列 y/10）就贴在提交按钮旁边，满了按钮直接禁用并说明原因。
 */
import { useRef, useState, type DragEvent } from "react";

import { Button } from "../components/Button";
import { useToast } from "../components/Toast";
import { useAsyncAction, describeError } from "../hooks/useAsyncAction";
import { useEnterSubmit } from "../hooks/useEnterSubmit";
import { cx } from "../lib/cx";
import {
  MAX_UPLOAD_BYTES,
  submitUrl,
  uploadFile,
  UploadCancelled,
  type TaskSummary,
  type UploadHandle,
} from "../api/tasks";
import type { CapacitySnapshot } from "./useTasks";
import { intakeBlockReason } from "./capacity";
import { formatBytes } from "./format";
import { ArrowRightIcon, BlockIcon, LinkIcon, UploadIcon } from "../design/icons";
import { detect } from "./platform";
import styles from "./workbench.module.css";

export interface ComposerProps {
  capacity: CapacitySnapshot | undefined;
  onCreated: (taskId: string) => void;
}

export function Composer({ capacity, onCreated }: ComposerProps) {
  const [value, setValue] = useState("");
  const [dragging, setDragging] = useState(false);
  const [upload, setUpload] = useState<{ name: string; ratio: number } | null>(null);
  const uploadRef = useRef<UploadHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toast = useToast();

  const detected = detect(value);
  const busy = upload !== null;

  const capacityReason = intakeBlockReason(capacity);

  const submit = useAsyncAction(
    async () => {
      const result = await submitUrl(value.trim());
      setValue("");
      return result;
    },
    {
      onSuccess: (result) => {
        if (result.duplicate) toast.info(result.message ?? "这个视频已有任务，已直接打开原任务");
        else toast.success("已加入转录队列");
        onCreated(result.id);
      },
    },
  );

  const startUpload = (file: File) => {
    if (busy) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error(
        "文件超过大小上限",
        `单文件不能超过 4 GiB，这个文件是 ${formatBytes(file.size)}`,
      );
      return;
    }
    if (capacityReason) {
      toast.error("暂时不能提交", capacityReason);
      return;
    }
    setUpload({ name: file.name, ratio: 0 });
    const handle = uploadFile(file, (ratio) =>
      setUpload((current) => (current ? { ...current, ratio } : current)),
    );
    uploadRef.current = handle;
    handle.promise
      .then((task: TaskSummary) => {
        toast.success("已开始转录", task.title);
        onCreated(task.id);
      })
      .catch((error: unknown) => {
        // 取消是用户自己的决定，不是失败，不该弹红条。
        if (error instanceof UploadCancelled) toast.info("已取消上传");
        else toast.error("上传失败", describeError(error));
      })
      .finally(() => {
        uploadRef.current = null;
        setUpload(null);
      });
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files.item(0);
    if (file) startUpload(file);
  };

  const inputRef = useRef<HTMLInputElement | null>(null);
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
      toast.info("先粘贴一个 B 站链接", "或者点「选择文件」上传本地音视频");
      return;
    }
    if (canSubmit) void submit.run();
  };

  const disabledReason = capacityReason ?? detected.reason ?? null;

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
            placeholder="粘贴视频链接，或把文件拖进来"
            aria-label="视频链接"
            aria-describedby="composer-hint"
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
            onClick={() => fileInputRef.current?.click()}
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
              if (file) startUpload(file);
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
          <span className={styles.uploadPercent}>{Math.round(upload.ratio * 100)}%</span>
          {/* 老代码没有取消入口，XHR 也没有 abort：传到一半只能刷新页面。 */}
          <button
            type="button"
            className={styles.ghostButton}
            onClick={() => uploadRef.current?.cancel()}
          >
            取消上传
          </button>
        </div>
      ) : null}

      {/* 提交被挡住的原因必须**看得见**。原来只写在按钮的 title 里，
          触屏没有 hover、读屏也不念 title，等于没写。 */}
      {disabledReason ? (
        <p className={styles.blockNotice} id="composer-block" role="status">
          <BlockIcon size={14} />
          {disabledReason}
        </p>
      ) : null}

      <div className={styles.composerFoot}>
        <div
          className={cx(
            styles.hint,
            detected.reason && value.trim() ? styles.hintError : undefined,
            detected.submittable ? styles.hintOk : undefined,
          )}
          id="composer-hint"
          role={detected.reason && value.trim() ? "alert" : undefined}
        >
          {value.trim() && detected.reason ? (
            detected.reason
          ) : detected.submittable ? (
            detected.label
          ) : (
            <>
              <b>B 站链接</b>可直接提交；抖音 / 小鹅通 / YouTube 需通过浏览器扩展提交 · 单文件 ≤ 4
              GiB · 时长 ≤ 60 分钟
            </>
          )}
        </div>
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
  if (!capacity) return <div className={styles.capacity}>容量读取中…</div>;
  const dots = Array.from({ length: capacity.per_user_limit }, (_, index) => index);
  return (
    <div className={styles.capacity} data-blocked={reason ? "true" : undefined}>
      <span className={styles.capacityDots} aria-hidden="true">
        {dots.map((index) => (
          <i key={index} data-on={index < capacity.active_mine ? "true" : "false"} />
        ))}
      </span>
      <span>
        进行中 {capacity.active_mine} / {capacity.per_user_limit} · 队列 {capacity.active_total} /{" "}
        {capacity.queue_limit}
      </span>
    </div>
  );
}
