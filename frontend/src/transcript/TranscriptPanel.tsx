/**
 * 转录面板 —— 正文 / 字幕 / 章节三视图的容器，以及片段编辑的写入路径。
 *
 * 状态刻意留在这一层而不是正文里，因为它们必须**活得比正文长**：
 *   · `expanded`（段落展开态）—— 任务每 3 秒轮询一次，翻译分批回填，保存片段
 *     会重排段落。老实现每次都 `replaceChildren` 整棵树，展开态存在 DOM class
 *     里，于是每一次重建都把用户展开的段落折回去（审计 H3）。这里它是一组
 *     **稳定的段落 key**，跨重建、跨切 tab 都还在。
 *   · `editingIndex` —— 切到字幕再切回来，编辑器不该消失。
 *
 * 写入路径只有一条：`updateSegment` → `segmentUpdatePatch` → `patchTask`。
 * 级联失效的 10 个字段 + 4 个派生元数据一次性写回本地缓存，
 * 少写一个下一次写操作就 409（见 segmentUpdate.ts）。
 */
import { useCallback, useMemo, useRef, useState, type Ref } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useToast } from "../components/Toast";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { updateSegment, type Chapter, type TaskDetail } from "../api/detail";
import { Timestamp } from "../detail/Timestamp";
import { statusExplanation } from "../detail/format";
import { usePlayback } from "../detail/playback";
import { patchTask } from "../detail/useDetailTask";
import { paragraphText, type ReadingParagraph } from "./grouping";
import { describeCascade, segmentUpdatePatch } from "./segmentUpdate";
import { TranscriptDocument, type TranscriptHandle } from "./TranscriptDocument";
import type { SentenceDecorator } from "./Paragraph";
import styles from "./transcript.module.css";

export type TranscriptView = "transcript" | "subtitles" | "chapters";

export interface TranscriptPanelProps {
  task: TaskDetail;
  view: TranscriptView;
  /** T3b 的搜索标记扩展点，透传给正文。必须是稳定引用。 */
  decorate?: SentenceDecorator | undefined;
  /** T3b 的跳转扩展点：拿到它就能把某一处命中滚进视野并展开所在段落。 */
  documentRef?: Ref<TranscriptHandle> | undefined;
}

export function TranscriptPanel({ task, view, decorate, documentRef }: TranscriptPanelProps) {
  const client = useQueryClient();
  const toast = useToast();
  const { seek } = usePlayback();

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [editingIndex, setEditingIndex] = useState<number | null>(null);

  // 保存时要用**此刻**的 content_revision 与 segments，而不是打开编辑器那一刻的。
  // 轮询可能在编辑期间更新了任务；用旧值发出去就是一次注定的 409。
  const latest = useRef(task);
  latest.current = task;

  const segments = task.segments ?? [];

  const onToggleExpand = useCallback((key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);

  const onExpand = useCallback((key: string) => {
    setExpanded((current) => (current.has(key) ? current : new Set(current).add(key)));
  }, []);

  const copy = useAsyncAction(
    async (text: string) => {
      if (!text.trim()) throw new Error("这一段没有可复制的文字");
      // 非安全上下文（http 直连 IP）下 clipboard 不存在。说清楚，别静默失败。
      if (!navigator.clipboard?.writeText) {
        throw new Error("当前页面不是安全上下文，浏览器不允许复制。请手动选中文字。");
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // 剪贴板 API 的原生报错是英文的 DOMException（"Document is not focused"
        // 之类），直接抛给用户等于没说。这里换成一句他能照做的话——
        // 失败原因几乎总是「窗口此刻没有焦点」或「站点权限被拒」。
        throw new Error("复制没有成功。请先点一下页面让它取得焦点，或手动选中文字复制。");
      }
    },
    { successMessage: "已复制这一段" },
  );

  // ⚠ 依赖必须是 `copy.run`（它是 useCallback([])，恒定）而不是 `copy` 整个对象——
  // useAsyncAction 每次渲染都返回一个新对象，写成 [copy] 会让这个回调每渲染一次
  // 就换一个身份，于是 125 个 memo 段落全部失效。实测：改前首屏每段提交 5 次，
  // 改后 1 次。
  const copyRun = copy.run;
  const onCopy = useCallback(
    (paragraph: ReadingParagraph) => {
      void copyRun(paragraphText(paragraph));
    },
    [copyRun],
  );

  const onSaveSegment = useCallback(
    async (index: number, text: string) => {
      const current = latest.current;
      const result = await updateSegment(
        current.id,
        index,
        text,
        Number(current.content_revision) || 0,
      );
      // 一次性写回：segments + 译文四件套 + 派生内容四件套 + updated_at + 4 把锁。
      patchTask(client, current.id, segmentUpdatePatch(current.segments ?? [], index, result));
      setEditingIndex(null);
      toast.success("片段已保存", describeCascade(result));
    },
    [client, toast],
  );

  const onCloseEditor = useCallback(() => setEditingIndex(null), []);
  const onSeek = useCallback((seconds: number) => seek(seconds), [seek]);

  const chapters = useMemo(
    () => [...(task.chapters ?? [])].sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0)),
    [task.chapters],
  );

  if (!segments.length) {
    return (
      <p className={styles.empty}>
        {task.status === "success"
          ? "这条任务成功了，但没有产出任何转录片段。请确认媒体里有清晰的语音。"
          : statusExplanation(task)}
      </p>
    );
  }

  if (view === "subtitles") {
    return (
      <ol className={styles.subtitles} aria-label="逐句字幕">
        {segments.map((segment, index) => (
          <li key={index} className={styles.subtitleRow}>
            <Timestamp seconds={Number(segment.start) || 0} className={styles.subtitleTime} />
            <span className={styles.subtitleText}>{segment.text}</span>
          </li>
        ))}
      </ol>
    );
  }

  if (view === "chapters") {
    if (!chapters.length) {
      return (
        <p className={styles.empty}>
          这条任务还没有章节。到右侧「AI 笔记」里生成一次，章节会和笔记一起出现。
        </p>
      );
    }
    return (
      <ol className={styles.chapters} aria-label="章节">
        {chapters.map((chapter: Chapter, index) => (
          <li key={index} className={styles.chapter}>
            <Timestamp seconds={Number(chapter.start) || 0}>
              {chapter.title || "未命名章节"}
            </Timestamp>
            {chapter.summary ? <p className={styles.chapterSummary}>{chapter.summary}</p> : null}
          </li>
        ))}
      </ol>
    );
  }

  return (
    <TranscriptDocument
      segments={segments}
      paragraphs={task.paragraphs ?? null}
      translations={task.translations ?? []}
      showTranslation={Boolean(task.translation_visible)}
      translationLang={task.translation_lang}
      decorate={decorate}
      expanded={expanded}
      onToggleExpand={onToggleExpand}
      onExpand={onExpand}
      editingIndex={editingIndex}
      onEdit={setEditingIndex}
      onCloseEditor={onCloseEditor}
      onSaveSegment={onSaveSegment}
      onCopy={onCopy}
      onSeek={onSeek}
      handleRef={documentRef}
    />
  );
}
