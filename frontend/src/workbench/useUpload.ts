/**
 * 上传一个文件并创建任务：容量预检 → 进度 → 取消 → 结果反馈。
 *
 * 从 Composer 里抽出来，因为**录音弹窗要走同一条路**。录完的音频就是一个
 * `File`，与用户从磁盘选的没有任何区别：同样要过大小上限、同样要过容量三闸、
 * 同样要能中途取消、失败时同样要显示后端的 detail。这些如果在录音弹窗里再写
 * 一遍，两份实现就会从第一次改动开始漂移（老代码里录音走的 `uploadFile()`
 * 和链接提交走的另一条路，正是这么漂开的：录音那条没有任何容量预检）。
 *
 * 同一时刻只允许一个上传在飞：`busy` 由调用方摊到按钮上，`startUpload` 自己
 * 也会拒绝第二次调用（ref 判定，同一帧内连点也拦得住）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";

import { useToast } from "../components/Toast";
import { describeError } from "../hooks/useAsyncAction";
import {
  MAX_UPLOAD_BYTES,
  uploadFile,
  UploadCancelled,
  type TaskSummary,
  type UploadHandle,
} from "../api/tasks";
import { taskPath } from "../app/navigation";
import { durationVerdict, oversizeReason, probeDuration } from "./mediaDuration";
import { insertTaskAtTop, optimisticTask, restoreTasks } from "./useTasks";

export interface UploadProgress {
  name: string;
  /** 0–1。 */
  ratio: number;
}

export interface UploadController {
  upload: UploadProgress | null;
  busy: boolean;
  /**
   * 预检不过就发 toast 说明原因并返回 false，不会留下半个进度条。
   *
   * 是异步的，因为时长预检要等浏览器读一次文件头（几十毫秒）。互斥闸在
   * `await` **之前**就合上，所以同一帧内连点两次仍然只有第一次会进去。
   */
  startUpload: (file: File) => Promise<boolean>;
  cancel: () => void;
}

export interface UseUploadOptions {
  /** 容量三闸的判定结果（workbench/capacity.ts）。null = 现在可以收。 */
  capacityReason: string | null;
  /** 服务端的真实媒体上限；没拿到就回落到常量。 */
  limits?: { seconds: number; bytes: number };
  onCreated: (taskId: string) => void;
  /** 上传成功后的额外动作，例如把录音弹窗关掉。 */
  onSuccess?: ((task: TaskSummary) => void) | undefined;
}

export function useUpload({
  capacityReason,
  limits,
  onCreated,
  onSuccess,
}: UseUploadOptions): UploadController {
  const [upload, setUpload] = useState<UploadProgress | null>(null);
  const client = useQueryClient();
  const handleRef = useRef<UploadHandle | null>(null);
  // 同步闸：state 要到下一次渲染才更新，同一帧内的第二次点击只有 ref 拦得住。
  const inFlight = useRef(false);
  const toast = useToast();

  // 回调放进 ref，让 startUpload 的身份稳定（录音弹窗会把它放进 effect 依赖）。
  const navigate = useNavigate();
  const latest = useRef({ capacityReason, limits, onCreated, onSuccess, navigate });
  latest.current = { capacityReason, limits, onCreated, onSuccess, navigate };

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
    async (file: File): Promise<boolean> => {
      if (inFlight.current) return false;
      // 闸在任何 await 之前合上：时长预检要等浏览器读文件头，那段时间里
      // 连点第二下必须被挡住，否则会同时起两个上传。
      inFlight.current = true;
      const give = (): false => {
        inFlight.current = false;
        return false;
      };

      const maxBytes = latest.current.limits?.bytes ?? MAX_UPLOAD_BYTES;
      if (file.size > maxBytes) {
        toast.error("文件超过大小上限", oversizeReason(file.size, maxBytes));
        return give();
      }
      const reason = latest.current.capacityReason;
      if (reason) {
        toast.error("暂时不能提交", reason);
        return give();
      }

      /* 时长预检。后端只收 60 分钟以内的媒体，而这一条过去要等整个文件
         传完才知道——4G 上一部两小时的录像是十几分钟的等待换一句 400。
         浏览器读元数据只要文件头那几十 KB，所以这里先问一次。
         读不到时长一律放行（见 mediaDuration.ts 的说明）：宁可让服务端
         去拒绝，也不能把一个合法文件挡在门外。 */
      const verdict = durationVerdict(await probeDuration(file), latest.current.limits?.seconds);
      if (!verdict.ok) {
        toast.error("这个文件太长了", verdict.reason);
        return give();
      }

      setUpload({ name: file.name, ratio: 0 });
      const handle = uploadFile(file, (ratio) =>
        setUpload((current) => (current ? { ...current, ratio } : current)),
      );
      handleRef.current = handle;
      handle.promise
        .then((task: TaskSummary) => {
          // 乐观插入：这一行在下一次列表请求回来之前就该在屏幕上。
          const previous = insertTaskAtTop(client, optimisticTask(task));
          try {
            // 文案与链接提交那条**逐字一致**：同一件事（任务进了队列）
            // 原来一处说「已开始转录」、一处说「已加入转录队列」，
            // 读的人得先判断这是不是两种不同的结果。
            toast.show({
              title: "已加入转录队列",
              description: task.title,
              variant: "success",
              action: {
                label: "打开任务",
                onClick: () => {
                  void latest.current.navigate(taskPath(task.id));
                },
              },
            });
            latest.current.onCreated(task.id);
            latest.current.onSuccess?.(task);
          } catch (error) {
            // 乐观写入之后的任何一步失败都要把缓存放回去，
            // 否则屏幕上会留下一条谁也不认识的行。
            restoreTasks(client, previous);
            throw error;
          }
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
    [client, toast],
  );

  const cancel = useCallback(() => {
    handleRef.current?.cancel();
  }, []);

  return { upload, busy: upload !== null, startUpload, cancel };
}
