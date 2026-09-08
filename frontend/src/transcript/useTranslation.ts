/**
 * 翻译执行器：16 条一批、串行、可取消、增量回填。
 *
 * ── 这一批要修的第一号缺陷（审计 H1）────────────────────────────────────
 *
 * 老实现在 16 条一批的循环体里**每批都调一次 `renderSegments()`**
 * （static/detail.js:1775，已删除）：整棵 `#segments` 被 `replaceChildren`，
 * 阅读分段的 O(n²) DP 重跑一遍，随后 `applyTranscriptFilter()` 又把搜索标记
 * 全量重打一次。1000 条转录 = 63 次全量重建。这就是用户翻译时觉得卡的直接原因，
 * 顺带还有两个副作用：用户展开的段落被反复折回去（H3），正在读的位置被冲掉。
 *
 * 新版这里**一个 DOM 节点都不碰**：每批只做一次
 * `patchTask({ translations })`。segments / paragraphs 的引用一动不动，
 * 于是 `groupSegments` 的 memo 不失效、段落不重建；每个 `<Paragraph>` 拿到的
 * 是「它自己那几句拼出来的译文字符串」，字符串没变的段落被 `memo` 挡在门外。
 * 一批回填 = 受影响的那两三段重渲染。
 *
 * 可观测性不是靠读代码相信：`TranscriptDocument` 和每个 `Paragraph` 都把自己的
 * 提交次数写在 `data-commits` 上，浏览器里读这两个数字就能量出真实重渲染范围。
 *
 * ── 并发保护（审计 §3.4，必须原样保留）────────────────────────────────
 *
 * `translation_generation` 是一个 16–64 位的随机串，**一轮翻译一个**。
 * 服务端 `reserve_translation_generation`（storage.py:1352）的规则是：
 *   · `begin_translation=true` → 抢占：把这一代和目标语言写进任务行；
 *     若语言变了，已存的译文数组一并清空
 *   · `begin_translation=false` → 校验：库里的语言与代号必须与本次请求一致，
 *     否则整批拒绝（409），`merge_translations` 也会再校验一次
 * 于是「用户切了语言，上一轮还有请求在飞」时，上一轮的写入会被服务端挡掉。
 *
 * 客户端这边再加一道：取消令牌。请求 await 回来之后先看 `run.cancelled`，
 * 已经作废就直接丢弃，连 `patchTask` 都不做——否则即使服务端没存，
 * 页面上也会先闪出一段属于上一个语言的译文。
 *
 * ── 为什么这一处不走 useAsyncAction ──────────────────────────────────
 *
 * 全站约定是异步一律走 `useAsyncAction`，本文件是**唯一的例外**，理由是
 * 它没有取消语义：它的互斥闸只在异步函数真正返回时才释放。翻译是一条可能跑
 * 好几分钟的多批流程，用户切语言或按停止时必须**立刻**恢复可点，而不是等
 * 最后一个批次从网络上回来。所以这里自带互斥闸 + 取消令牌，
 * 并保证与 useAsyncAction 相同的三件事：防重复、错误捕获、单一反馈通道。
 * 同文件里的「显示/隐藏译文」仍然走 useAsyncAction。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useToast } from "../components/Toast";
import { useAsyncAction } from "../hooks/useAsyncAction";
import {
  newTranslationGeneration,
  setTranslationVisible,
  translateBatch,
  type TaskDetail,
} from "../api/detail";
import { patchTask } from "../detail/useDetailTask";
import {
  hasTranslations,
  languageLabel,
  planTranslation,
  TRANSLATE_BATCH_SIZE,
  translationVisible,
} from "./translate";

export interface TranslationProgress {
  done: number;
  total: number;
  lang: string;
}

export interface TranslationController {
  /** 正在跑一轮翻译。 */
  pending: boolean;
  progress: TranslationProgress | null;
  /** 开始翻译成当前选定语言。已经在跑就什么都不做。 */
  start: () => void;
  /** 停止这一轮。已经翻好的部分保留，在飞的那一批被丢弃。 */
  stop: () => void;
  /** 译文当前是否显示（含「存的那份译文属于当前语言吗」这一层判定）。 */
  visible: boolean;
  /** 有没有可显示的译文。没有就不显示那颗切换按钮。 */
  hasContent: boolean;
  visibilityPending: boolean;
  toggleVisible: () => void;
}

export interface TranslationOptions {
  task: TaskDetail;
  /** 用户选定的目标语言（偏好键 vt-translate-lang）。 */
  lang: string;
  /** 用户自带 AI Key 的请求头。见 api/ai.ts。 */
  aiHeaders: Record<string, string>;
}

interface RunToken {
  cancelled: boolean;
  generation: string;
  lang: string;
}

export function useTranslation({ task, lang, aiHeaders }: TranslationOptions): TranslationController {
  const client = useQueryClient();
  const toast = useToast();

  const [pending, setPending] = useState(false);
  const [progress, setProgress] = useState<TranslationProgress | null>(null);

  /** 当前这一轮。null = 没有在跑。取消就是把它的 cancelled 置位。 */
  const run = useRef<RunToken | null>(null);
  /**
   * 用户在本次会话里**显式**按过「隐藏译文」。
   *
   * 审计 K2：老实现每次翻译拿到首批非空译文就强制 `setTranslationVisibility(true)`，
   * 把用户刚刚做出的「隐藏」决定覆盖掉。新版只在用户没有表过态时才自动展开——
   * 他既然专门点了隐藏，翻完之后就不该自作主张地掀开。
   */
  const hiddenByUser = useRef(false);

  // 循环体里要用**此刻**的任务与语言，而不是启动那一刻闭包捕获的。
  const latest = useRef({ task, lang, aiHeaders });
  latest.current = { task, lang, aiHeaders };

  const visible = translationVisible(task.translation_visible, task.translation_lang, lang);
  const hasContent = hasTranslations(task.translations, task.translation_lang, lang);

  const stop = useCallback(() => {
    const current = run.current;
    if (!current) return;
    current.cancelled = true;
    run.current = null;
    setPending(false);
    setProgress(null);
  }, []);

  // 组件卸载（切走页面、专注模式收起左栏）时把在飞的这一轮作废，
  // 否则它回来还会往一个已经不存在的界面上写状态。
  useEffect(() => stop, [stop]);

  const start = useCallback(() => {
    if (run.current) return; // 互斥闸：同一轮不许重入
    const snapshot = latest.current;
    const total = snapshot.task.segments?.length ?? 0;
    if (!total) {
      toast.error("这条任务还没有转录内容，暂时不能翻译");
      return;
    }
    const target = snapshot.lang;
    const token: RunToken = {
      cancelled: false,
      generation: newTranslationGeneration(),
      lang: target,
    };
    run.current = token;
    setPending(true);
    setProgress({ done: 0, total, lang: target });

    void (async () => {
      const taskId = snapshot.task.id;
      const label = languageLabel(target);
      // 缓存只属于它自己那个语言：语言不同就当作一份都没有。
      const reusable = snapshot.task.translation_lang === target;
      const cache: string[] = reusable ? [...(snapshot.task.translations ?? [])] : [];
      while (cache.length < total) cache.push("");

      let began = false;
      let announced = false;
      try {
        for (const step of planTranslation(total, cache, reusable, TRANSLATE_BATCH_SIZE)) {
          if (token.cancelled) return;
          if (step.cached) {
            // 已经翻好的一批：不调模型，也不写缓存，只把进度推过去。
            setProgress({ done: step.start + step.count, total, lang: target });
            continue;
          }
          const result = await translateBatch(
            taskId,
            {
              start: step.start,
              count: step.count,
              targetLang: target,
              generation: token.generation,
              // 只有整轮的第一次真实请求是 true —— 它让服务端 reserve 这一代。
              begin: !began,
            },
            snapshot.aiHeaders,
          );
          // ⚠ 并发保护的客户端半边：切语言 / 按停止之后飞回来的这一批，
          // 一个字都不许写进页面，否则会看到上一个语言的译文串进来。
          if (token.cancelled) return;

          if (result.skipped) {
            toast.info(
              `转录本身就是${languageLabel(result.target || target)}`,
              "没有调用翻译模型，也没有产生费用",
            );
            return;
          }
          began = true;

          const merged = cache.slice();
          result.translations.forEach((text, offset) => {
            merged[step.start + offset] = text;
          });
          cache.length = 0;
          cache.push(...merged);

          // ★ 增量回填：只换 translations 一个字段。
          //   segments / paragraphs 的引用不变 → 分段 memo 不失效 → 段落不重建。
          patchTask(client, taskId, {
            translations: merged,
            translation_lang: result.target || target,
            translation_generation: result.translation_generation || token.generation,
          });

          if (!announced && result.translations.some((text) => String(text || "").trim())) {
            announced = true;
            const stored = latest.current.task;
            if (!stored.translation_visible && !hiddenByUser.current) {
              const shown = await setTranslationVisible(taskId, true);
              if (token.cancelled) return;
              patchTask(client, taskId, {
                translation_visible: shown.translation_visible,
                updated_at: shown.updated_at,
              });
            }
          }

          setProgress({ done: step.start + step.count, total, lang: target });
          if (result.done) break;
        }
        if (token.cancelled) return;
        toast.success(`已翻译成${label}`, "译文逐段跟在原文下面");
      } catch (error) {
        if (token.cancelled) return;
        // 单一反馈通道。老实现在这里同时 showPageError + toast，
        // 同一句话在页面顶部和右下角各出现一次（审计 C 节）。
        toast.error(error instanceof Error ? error.message : "翻译失败，请稍后重试");
      } finally {
        // 只有「我还是当前这一轮」才收尾——否则会把后一轮的进行中状态抹掉。
        if (run.current === token) {
          run.current = null;
          setPending(false);
          setProgress(null);
        }
      }
    })();
  }, [client, toast]);

  const visibility = useAsyncAction(
    async (next: boolean) => {
      const result = await setTranslationVisible(latest.current.task.id, next);
      patchTask(client, latest.current.task.id, {
        translation_visible: result.translation_visible,
        updated_at: result.updated_at,
      });
      return result.translation_visible;
    },
    { silent: true },
  );

  const visibilityRun = visibility.run;
  const toggleVisible = useCallback(() => {
    const next = !translationVisible(
      latest.current.task.translation_visible,
      latest.current.task.translation_lang,
      latest.current.lang,
    );
    // 用户表过态就记下来：翻译流程之后不再自作主张地掀开（审计 K2）。
    hiddenByUser.current = !next;
    void visibilityRun(next);
  }, [visibilityRun]);

  return useMemo(
    () => ({
      pending,
      progress,
      start,
      stop,
      visible,
      hasContent,
      visibilityPending: visibility.pending,
      toggleVisible,
    }),
    [pending, progress, start, stop, visible, hasContent, visibility.pending, toggleVisible],
  );
}
