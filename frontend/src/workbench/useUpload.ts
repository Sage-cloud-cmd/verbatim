/**
 * 上传一个文件并创建任务：容量预检 → 进度 → 取消 → 结果反馈。
 *
 * 从 Composer 里抽出来，因为**录音弹窗要走同一条路**。录完的音频就是一个
 * `File`，与用户从磁盘选的没有任何区别：同样要过 4 GiB 上限、同样要过容量三闸、
 * 同样要能中途取消、失败时同样要显示后端的 detail。这些如果在录音弹窗里再写
 * 一遍，两份实现就会从第一次改动开始漂移（老代码里录音走的 `uploadFile()`
 * 和链接提交走的另一条路，正是这么漂开的：录音那条没有任何容量预检）。
 *
 * 同一时刻只允许一个上传在飞：`busy` 由调用方摊到按钮上，`startUpload` 自己
 * 也会拒绝第二次调用（ref 判定，同一帧内连点也拦得住）。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useToast } from "../components/Toast";
import { describeError } from "../hooks/useAsyncAction";
import {
  MAX_UPLOAD_BYTES,
  uploadFile,
  UploadCancelled,
  type TaskSummary,
  type UploadHandle,
} from "../api/tasks";
import { formatBytes } from "./format";

export interface UploadProgress {
  name: string;
  /** 0–1。 */
  ratio: number;
}

export interface UploadController {
  upload: UploadProgress | null;
  busy: boolean;
  /** 预检不过就发 toast 说明原因并返回 false，不会留下半个进度条。 */
  startUpload: (file: File) => boolean;
  cancel: () => void;
}

export interface UseUploadOptions {
  /** 容量三闸的判定结果（workbench/capacity.ts）。null = 现在可以收。 */
  capacityReason: string | null;
  onCreated: (taskId: string) => void;
  /** 上传成功后的额外动作，例如把录音弹窗关掉。 */
  onSuccess?: ((task: TaskSummary) => void) | undefined;
}

export function useUpload({
  capacityReason,
  onCreated,
  onSuccess,
}: UseUploadOptions): UploadController {
  const [upload, setUpload] = useState<UploadProgress | null>(null);
  const handleRef = useRef<UploadHandle | null>(null);
  // 同步闸：state 要到下一次渲染才更新，同一帧内的第二次点击只有 ref 拦得住。
  const inFlight = useRef(false);
  const toast = useToast();

  // 回调放进 ref，让 startUpload 的身份稳定（录音弹窗会把它放进 effect 依赖）。
  const latest = useRef({ capacityReason, onCreated, onSuccess });
  latest.current = { capacityReason, onCreated, onSuccess };

  // 组件卸载时把还在飞的上传断掉：留着它只会在没人看的页面上继续占带宽，
  // 成功回调也会落在一个已经卸载的组件上。
  useEffect(
    () => () => {
      handleRef.current?.cancel();
      handleRef.current = null;
      inFlight.current = false;
    },
    [],
  );

  const startUpload = useCallback(
    (file: File): boolean => {
      if (inFlight.current) return false;
      if (file.size > MAX_UPLOAD_BYTES) {
        toast.error(
          "文件超过大小上限",
          `单文件不能超过 4 GiB，这个文件是 ${formatBytes(file.size)}`,
        );
        return false;
      }
      const reason = latest.current.capacityReason;
      if (reason) {
        toast.error("暂时不能提交", reason);
        return false;
      }
      inFlight.current = true;
      setUpload({ name: file.name, ratio: 0 });
      const handle = uploadFile(file, (ratio) =>
        setUpload((current) => (current ? { ...current, ratio } : current)),
      );
      handleRef.current = handle;
      handle.promise
        .then((task: TaskSummary) => {
          toast.success("已开始转录", task.title);
          latest.current.onCreated(task.id);
          latest.current.onSuccess?.(task);
        })
        .catch((error: unknown) => {
          // 取消是用户自己的决定，不是失败，不该弹红条。
          if (error instanceof UploadCancelled) toast.info("已取消上传");
          else toast.error("上传失败", describeError(error));
        })
        .finally(() => {
          handleRef.current = null;
          inFlight.current = false;
          setUpload(null);
        });
      return true;
    },
    [toast],
  );

  const cancel = useCallback(() => {
    handleRef.current?.cancel();
  }, []);

  return { upload, busy: upload !== null, startUpload, cancel };
}
