/**
 * 录音转录。
 *
 * 三个老缺陷在这里被堵上：
 *   1. **麦克风常亮**。老代码只在 `recorder.onstop` 里 `track.stop()`，用户切走
 *      页签或直接刷新时那条轨还开着，浏览器标签上的红点与系统里的麦克风指示灯
 *      一直亮着。这里在卸载与关闭两条路径上都强制 `recorder.stop()` + `track.stop()`。
 *   2. **没有时长上限**。后端只收 60 分钟以内的媒体，老代码让人录到多久都行，
 *      超时的那一段要等上传完成才被拒绝。这里到 60:00 自动停止并开始上传，
 *      上限常量直接引 api/tasks 的 MAX_MEDIA_SECONDS，不再写第二个 3600。
 *   3. **上传是另一条路**。老代码录完直接调 `uploadFile()`，绕过了容量三闸，
 *      也没有进度与取消。这里走与 Composer 完全相同的 useUpload。
 *
 * 录音进行中关闭弹窗要两步：录音是**不可重来**的现场输入，一次误触把它扔掉
 * 没有任何补救办法。第一次关闭只警告，再点一次才真的丢弃。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { useToast } from "../components/Toast";
import { MicIcon, StopIcon } from "../design/icons";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import { useUpload } from "../workbench/useUpload";
import {
  describeRecorderError,
  formatClock,
  pickRecordingMime,
  reachedRecordingLimit,
  recordingFileName,
  recordingLimitText,
  recordingSupport,
} from "./recordState";
import styles from "./dialogs.module.css";

export interface RecordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  capacityReason: string | null;
  onCreated: (taskId: string) => void;
}

export function RecordDialog({
  open,
  onOpenChange,
  capacityReason,
  onCreated,
}: RecordDialogProps) {
  const toast = useToast();
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [discardArmed, setDiscardArmed] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const timerRef = useRef(0);
  /** true = 这次 stop 是「丢弃」，不要上传。关闭弹窗与卸载都会置位。 */
  const discarding = useRef(false);

  const upload = useUpload({
    capacityReason,
    onCreated,
    onSuccess: () => onOpenChange(false),
  });

  // 能力检测放在渲染期算：它只读几个全局，没有副作用。
  const support = recordingSupport({
    secureContext: typeof window !== "undefined" && window.isSecureContext,
    hasMediaDevices: typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia),
    hasRecorder: typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined",
    mime:
      typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined"
        ? pickRecordingMime((type) => MediaRecorder.isTypeSupported(type))
        : "",
  });

  /** 停表 + 关轨。**任何**退出路径都要经过它，麦克风才不会留在开着的状态。 */
  const teardown = useCallback(() => {
    window.clearInterval(timerRef.current);
    timerRef.current = 0;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  // 卸载：整页被替换掉时同样要关轨。老代码这里什么也没做。
  useEffect(() => {
    return () => {
      discarding.current = true;
      teardown();
    };
  }, [teardown]);

  /**
   * 关掉之后把这一屏的临时状态清干净。
   *
   * 这个组件由 WorkbenchPage 常驻挂载（只有 `open` 在切），所以 state 会跨越
   * 一次开关活下来。`discardArmed` 留着最危险：布防过一次（点「关闭」）、接着
   * 点「停止并上传」正常收尾，下次再录时**第一次**点关闭就会直接丢弃这段录音，
   * 而界面上没有任何东西提示它已经布防。录音不可重来，这一下没有补救。
   */
  useEffect(() => {
    if (open) return;
    setDiscardArmed(false);
    setError(null);
    setSeconds(0);
  }, [open]);

  const stop = useCallback(() => {
    setRecording(false);
    teardown();
  }, [teardown]);

  const start = useAsyncAction(
    async () => {
      setError(null);
      const mime = pickRecordingMime((type) => MediaRecorder.isTypeSupported(type));
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (caught) {
        throw new Error(describeRecorderError(caught));
      }
      streamRef.current = stream;
      chunksRef.current = [];
      discarding.current = false;
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorderRef.current = recorder;
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
      });
      recorder.addEventListener("stop", () => {
        const parts = chunksRef.current;
        chunksRef.current = [];
        if (discarding.current || parts.length === 0) return;
        const blob = new Blob(parts, { type: mime });
        const file = new File([blob], recordingFileName(mime, new Date()), {
          type: mime.split(";")[0] ?? "audio/webm",
        });
        // 与 Composer 完全相同的上传路径：容量预检、进度、取消、失败文案。
        upload.startUpload(file);
      });
      recorder.start(1000);
      startedAt.current = Date.now();
      setSeconds(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        const elapsed = (Date.now() - startedAt.current) / 1000;
        setSeconds(elapsed);
        // 到 60:00 自动停止：后端不收更长的媒体，让人录满再拒绝是浪费。
        if (reachedRecordingLimit(elapsed)) {
          stop();
          toast.info("已录满 60 分钟", "录音已自动停止，正在上传");
        }
      }, 250);
    },
    { silent: true, onError: (caught) => setError(caught instanceof Error ? caught.message : "无法开始录制") },
  );

  const attemptClose = useCallback(() => {
    if (!recording) {
      onOpenChange(false);
      return;
    }
    if (discardArmed) {
      discarding.current = true;
      stop();
      setDiscardArmed(false);
      toast.info("已放弃这段录音");
      onOpenChange(false);
      return;
    }
    setDiscardArmed(true);
    setError("录音还在进行：再点一次关闭会放弃这段录音；想保留就点「停止并上传」。");
  }, [recording, discardArmed, stop, onOpenChange, toast]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          onOpenChange(true);
          return;
        }
        attemptClose();
      }}
      title="录音转录"
      description="录下麦克风里的声音，停止后自动上传并创建任务。"
      /* 录音进行中不许点遮罩关掉：现场输入丢了就没有了。 */
      dismissible={!recording}
      footer={
        <div className={styles.actions}>
          <div className={styles.actionsEnd}>
            <Button variant="ghost" onClick={attemptClose}>
              {recording && discardArmed ? "放弃录音" : "关闭"}
            </Button>
            {recording ? (
              <Button variant="primary" icon={<StopIcon size={16} />} onClick={stop}>
                停止并上传
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={<MicIcon size={16} />}
                disabled={!support.supported || upload.busy}
                {...start.buttonProps}
                loadingLabel="正在启动…"
              >
                开始录制
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className={styles.stack}>
        <div className={styles.recordBox}>
          <span
            className={cx(styles.orb, recording && styles.orbLive)}
            data-motion={recording ? "essential" : undefined}
            aria-hidden="true"
          >
            <MicIcon size={22} />
          </span>
          <div className={styles.recordMeta}>
            <span className={styles.recordTitle}>{recording ? "正在录制" : "录制麦克风音频"}</span>
            <span className={cx(styles.clock, "mono")} role="timer" aria-live="off">
              {formatClock(seconds)}
            </span>
          </div>
        </div>

        <p className={styles.note}>{recordingLimitText()}</p>

        {!support.supported ? (
          <p className={cx(styles.status, styles.statusError)} role="alert">
            {support.reason}
          </p>
        ) : null}

        {capacityReason ? (
          <p className={cx(styles.status, styles.statusError)} role="status">
            {capacityReason}
          </p>
        ) : null}

        {error ? (
          <p className={cx(styles.status, styles.statusError)} role="alert">
            {error}
          </p>
        ) : null}

        {upload.upload ? (
          <div className={styles.progress} role="status">
            <span className={styles.progressName}>{upload.upload.name}</span>
            <div
              className={styles.progressTrack}
              role="progressbar"
              aria-valuenow={Math.round(upload.upload.ratio * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="上传进度"
            >
              <div
                className={styles.progressFill}
                style={{ "--p": upload.upload.ratio } as React.CSSProperties}
              />
            </div>
            <span className="mono">{Math.round(upload.upload.ratio * 100)}%</span>
            <Button size="sm" variant="ghost" onClick={upload.cancel}>
              取消上传
            </Button>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
