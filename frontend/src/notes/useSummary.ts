/**
 * AI 笔记的数据层：生成（同步 / 后台）、轮询、编辑保存。
 *
 * ── 为什么后台任务的真相只能在服务端 ───────────────────────────────────
 * 长视频（转录渲染后 >18000 字符）走 202：服务端建一条 summary_job 自己跑，
 * 前端拿到的只是一张单据。于是「现在有没有任务在跑」这件事**不能**记在组件
 * state 里——刷新一次、换个标签页、甚至换台设备，那个任务都还在跑。
 * 所以这里把 job 做成一条独立的 query：进页面先拉一次（断线/刷新自动接上），
 * 只有它处于 queued/running 时才按 1500ms 续拍，落定即停表。
 *
 * ── 轮询只有一条通路 ──────────────────────────────────────────────────
 * 全模块只有 `fetchSummaryJob` 这一个函数会碰 `/summary-job`，节拍由
 * TanStack 的 `refetchInterval` 给。不要再写 setInterval：老实现那条
 * `setTimeout(poll, 1500)` 在组件卸载后仍在跑，切走再回来会叠出两条。
 *
 * ── 完成之后必须回源 ──────────────────────────────────────────────────
 * job 变成 success 时，笔记正文并不在 job 对象里（它只带进度），必须回头
 * 重新拉一次任务。少这一步，用户看到的是「100% 完成」加一片空白。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useToast } from "../components/Toast";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { ApiError } from "../api/client";
import { aiHeaders } from "../api/ai";
import {
  fetchSummaryJob,
  generateSummary,
  isBackgroundSummary,
  updateSummary,
  type SummaryJob,
  type TaskDetail,
} from "../api/detail";
import type { CurrentUser } from "../api/session";
import { invalidateTask, patchTask, taskKey } from "../detail/useDetailTask";
import { advanceSummaryProgress, isJobActive, type NoteTemplate } from "./notesState";

/** 与契约层注释里写死的节拍一致。 */
export const SUMMARY_POLL_INTERVAL_MS = 1500;
/** 429（限流）之后按钮的静默期。再点也只是再挨一次 429。 */
export const RATE_LIMIT_COOLDOWN_MS = 10_000;

export const summaryJobKey = (taskId: string) => ["summary-job", taskId] as const;

export function useSummaryJob(taskId: string, enabled: boolean) {
  return useQuery({
    queryKey: summaryJobKey(taskId),
    queryFn: ({ signal }) => fetchSummaryJob(taskId, signal),
    enabled: Boolean(taskId) && enabled,
    staleTime: 1000,
    // 后台任务的真相在服务端，一次网络抖动不代表它停了：失败也接着拍。
    retry: 1,
    refetchInterval: (query) =>
      isJobActive(query.state.data?.job) ? SUMMARY_POLL_INTERVAL_MS : false,
    refetchIntervalInBackground: false,
  });
}

export interface UseSummaryResult {
  job: SummaryJob | null;
  completionVersion: number;
  /** 一次 `POST /summary` 正在飞。 */
  generating: boolean;
  /** 刚吃过 429，按钮此刻按不动（剩余秒数由界面自己不必显示，写在提示里）。 */
  cooling: boolean;
  generate: (template: NoteTemplate) => void;
  /** 保存编辑。返回 true 表示已保存，false 表示失败（提示已经发过了）。 */
  save: (text: string) => Promise<boolean>;
  saving: boolean;
  /** 上一次保存撞了 409：界面据此显示「刷新后再试」。 */
  conflict: boolean;
  clearConflict: () => void;
  /** 重新拉任务（「刷新后再试」那条内联链接用）。 */
  refresh: () => void;
}

export function useSummary(
  task: TaskDetail | undefined,
  user: CurrentUser | undefined,
  onOpenAI?: () => void,
): UseSummaryResult {
  const taskId = task?.id ?? "";
  const client = useQueryClient();
  const toast = useToast();

  const jobQuery = useSummaryJob(taskId, task?.status === "success");
  const displayedJob = useRef<SummaryJob | null>(null);
  const job = advanceSummaryProgress(displayedJob.current, jobQuery.data?.job ?? null);
  displayedJob.current = job;

  const [completionVersion, setCompletionVersion] = useState(0);
  const [cooling, setCooling] = useState(false);
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    if (!cooling) return;
    const timer = window.setTimeout(() => setCooling(false), RATE_LIMIT_COOLDOWN_MS);
    return () => window.clearTimeout(timer);
  }, [cooling]);

  /**
   * 后台任务落定的那一刻做两件事：回源取正文、告诉用户。
   *
   * 用 ref 记住上一次看到的 (id, status)，因为轮询每 1.5 秒回来一次，
   * 只比状态字符串会在整个 success 期间反复触发。
   */
  const seenRef = useRef<string>("");
  useEffect(() => {
    if (!job || !taskId) return;
    const stamp = `${job.id}:${job.status}`;
    if (seenRef.current === stamp) return;
    const first = seenRef.current === "";
    seenRef.current = stamp;
    // 首次挂载时看到的落定状态是「上一次的结果」，不该再弹一次提示。
    if (first) return;
    if (job.status === "success") {
      setCompletionVersion((n) => n + 1);
      invalidateTask(client, taskId);
      toast.success("AI 笔记已生成", "长视频是分段分析后综合的，时间戳都可以点");
    }
    if (job.status === "failed") {
      invalidateTask(client, taskId);
    }
  }, [job, taskId, client, toast]);

  const generateAction = useAsyncAction(
    async (template: NoteTemplate) => {
      const result = await generateSummary(taskId, { template, aiHeaders: aiHeaders(user) });
      if (isBackgroundSummary(result)) {
        // 202：把单据直接写进 job 缓存，轮询立刻开始，不必等下一次 refetch。
        client.setQueryData(summaryJobKey(taskId), { job: result.job });
        seenRef.current = `${result.job.id}:${result.job.status}`;
        return result;
      }
      // 200：正文已经在手上，直接写回任务缓存——省一次往返，
      // 也让 4 个乐观锁字段立刻生效（漏接下一次编辑必然 409）。
      patchTask(client, taskId, {
        summary_md: result.summary_md ?? "",
        chapters: result.chapters ?? [],
        content_revision: result.content_revision,
        mindmap_revision: result.mindmap_revision,
        mindmap_source_signature: result.mindmap_source_signature,
        summary_mode: result.summary_mode,
        // 服务端生成笔记时把导图清空了（mindmap={}），本地也必须跟着清。
        mindmap: {},
      });
      return result;
    },
    {
      // 反馈只有一条通道：toast。界面上不再重复一遍同样的话。
      silent: true,
      onSuccess: (result) => {
        if (isBackgroundSummary(result)) {
          toast.info(
            result.created ? "已转入后台生成" : "这条任务已经在后台生成中",
            "视频较长，分段分析需要一会儿；这一页会自己更新，可以先去看别的",
          );
          return;
        }
        setCompletionVersion((n) => n + 1);
        if (result.summary_mode === "local_fallback") {
          toast.info("已生成本地提纲", "本站没有可用的 AI，先给你一份确定性的结构提纲");
          return;
        }
        toast.success("AI 笔记已生成");
      },
      onError: (error) => {
        const status = error instanceof ApiError ? error.status : 0;
        if (status === 429) setCooling(true);
        toast.show({
          title: status === 429 ? "生成任务排满了" : "笔记没有生成",
          description: (error instanceof Error ? error.message : "请稍后重试").replace(/返回首页[^）]*查看原因/g, "打开 AI 设置检查连接"),
          variant: "error",
          ...(onOpenAI ? { action: { label: "打开 AI 设置", onClick: onOpenAI } } : {}),
        });
      },
    },
  );

  const generateRun = generateAction.run;
  const generate = useCallback(
    (template: NoteTemplate) => {
      if (cooling) return;
      void generateRun(template);
    },
    [cooling, generateRun],
  );

  const saveAction = useAsyncAction(
    async (text: string) => {
      if (!task) throw new Error("任务还没加载完");
      const result = await updateSummary(
        taskId,
        text,
        task.content_revision,
        task.mindmap_source_signature,
      );
      patchTask(client, taskId, {
        summary_md: result.summary_md,
        updated_at: result.updated_at,
        content_revision: result.content_revision,
        mindmap_revision: result.mindmap_revision,
        mindmap_source_signature: result.mindmap_source_signature,
        summary_mode: result.summary_mode,
        mindmap: {},
      });
      return result;
    },
    {
      silent: true,
      onSuccess: () => {
        setConflict(false);
        toast.success("笔记已保存");
      },
      onError: (error) => {
        const status = error instanceof ApiError ? error.status : 0;
        // 409 有两句不同的话（字幕变了 / 笔记在别处被改过），服务端分得清，
        // 前端原样转达即可，绝不自己编一句概括。
        if (status === 409) setConflict(true);
        toast.error("这次没有保存", error instanceof Error ? error.message : "请稍后重试");
      },
    },
  );

  const saveRun = saveAction.run;
  const save = useCallback(
    async (text: string) => Boolean(await saveRun(text)),
    [saveRun],
  );

  const refresh = useCallback(() => {
    if (!taskId) return;
    setConflict(false);
    void client.refetchQueries({ queryKey: taskKey(taskId) });
  }, [client, taskId]);

  const clearConflict = useCallback(() => setConflict(false), []);

  return {
    job,
    completionVersion,
    generating: generateAction.pending,
    cooling,
    generate,
    save,
    saving: saveAction.pending,
    conflict,
    clearConflict,
    refresh,
  };
}
