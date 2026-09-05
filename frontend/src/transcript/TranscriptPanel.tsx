/**
 * 转录面板 —— 正文 / 字幕 / 章节三视图的容器，片段编辑的写入路径，
 * 以及 T3b 接进来的指挥条（搜索 / 翻译 / 智能分段）。
 *
 * 状态刻意留在这一层而不是正文里，因为它们必须**活得比正文长**：
 *   · `expanded`（段落展开态）—— 任务每 3 秒轮询一次，翻译分批回填，保存片段
 *     会重排段落。老实现每次都 `replaceChildren` 整棵树，展开态存在 DOM class
 *     里，于是每一次重建都把用户展开的段落折回去（审计 H3）。这里它是一组
 *     **稳定的段落 key**，跨重建、跨切 tab 都还在。
 *   · `editingIndex` —— 切到字幕再切回来，编辑器不该消失。
 *   · 搜索态 —— 切到字幕再切回来，搜索词与命中不该丢。
 *
 * ── 面板头由这一层渲染（本次版面改造）────────────────────────────────
 *
 * 原来左栏顶上叠着三行「不是内容」的东西：面板头（标题 + 计数 + tab）、
 * 粘在正文上沿的指挥条（搜索 / 翻译 / 智能分段）、以及一行键盘说明。
 * 1440×900 下它们一共吃掉 172px，正文只剩九句话。
 *
 * 三行合成一行的前提是：tab（页面态）和工具（面板内部态，尤其是搜索）必须由
 * **同一个组件**渲染，否则工具够不到搜索状态。所以 Panel + PanelHead 从
 * DetailPage 移到这里，页面只把 tab 的值和回调传进来。
 *
 * 写入路径只有一条：`updateSegment` → `segmentUpdatePatch` → `patchTask`。
 * 级联失效的 10 个字段 + 4 个派生元数据一次性写回本地缓存，
 * 少写一个下一次写操作就 409（见 segmentUpdate.ts）。
 *
 * ── 搜索的两条纪律（T3b）────────────────────────────────────────────
 *
 * 1. **命中标记走 React，不改 DOM。** 老实现用 TreeWalker 把命中的文本节点
 *    就地换成 `<mark>`（审计 H4）；在 React 里那些文本节点是受管的，被换掉之后
 *    React 手里的 fiber 与真实 DOM 对不上，下一次重渲染就会出乱子。
 *    这里改成一个逐句的 `decorate(text, row) => ReactNode`，由 React 渲染 `<mark>`。
 * 2. **`decorate` 必须是稳定引用。** 它是 memo 段落的 prop，换一次身份就是
 *    上百个段落一起重渲染。所以它只跟搜索词走，「当前是第几处」由
 *    useTranscriptSearch 直接写 `data-current` 属性，不进渲染路径。
 */
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useToast } from "../components/Toast";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { updateSegment, type Chapter, type TaskDetail } from "../api/detail";
import type { CurrentUser } from "../api/session";
import { Panel, PanelBody, PanelHead, PanelTabs, TranscriptSkeleton } from "../detail/Panels";
import { Timestamp } from "../detail/Timestamp";
import { statusExplanation } from "../detail/format";
import { usePlayback } from "../detail/playback";
import { patchTask } from "../detail/useDetailTask";
import { cx } from "../lib/cx";
import { paragraphText, type ReadingParagraph } from "./grouping";
import { describeCascade, segmentUpdatePatch } from "./segmentUpdate";
import { TranscriptDocument, type TranscriptHandle } from "./TranscriptDocument";
import { TranscriptTools } from "./TranscriptTools";
import { translationVisible } from "./translate";
import { useTranscriptSearch } from "./useTranscriptSearch";
import styles from "./transcript.module.css";

export type TranscriptView = "transcript" | "subtitles" | "chapters";

/**
 * 三个视图的标签。
 *
 * 「转录 / 字幕 / 章节」改成「正文 / 逐句 / 章节」：面板本身就叫转录，里面再放
 * 一个叫「转录」的 tab 是把同一个词说了两遍；而「字幕」并没有告诉读者它和
 * 「转录」差在哪。新标签说的是形态——整段读的正文，还是一句一行的逐句表。
 * 内部键（transcript / subtitles / chapters）一个都不动：它是搜索行模型、
 * 深链和测试共用的标识。
 */
const VIEWS = [
  { value: "transcript", label: "正文" },
  { value: "subtitles", label: "逐句" },
  { value: "chapters", label: "章节" },
] as const;

export interface TranscriptPanelProps {
  task: TaskDetail | undefined;
  /** 任务还在加载。此时只出面板头与骨架屏。 */
  loading: boolean;
  view: TranscriptView;
  onView: (next: string) => void;
  /** 面板在版面里的角色（flex 伸展、容器查询），由页面层给。 */
  className?: string | undefined;
  /** 翻译目标语言（偏好键 vt-translate-lang，按账号分区，由页面层持有）。 */
  translateLang: string;
  onTranslateLang: (code: string) => void;
  /** 用于取用户自己的 AI Key（翻译与智能分段都要）。 */
  user: CurrentUser | undefined;
}

/**
 * 外壳：只决定「现在有没有内容可渲染」。
 *
 * 拆成两层是因为下面那一层挂满了 hook（搜索、翻译、编辑），它们都要求 task
 * 已经在手；而面板头在加载期间就得占好位置，否则内容到达时整栏会跳一下。
 */
export function TranscriptPanel({
  task,
  loading,
  view,
  onView,
  className,
  translateLang,
  onTranslateLang,
  user,
}: TranscriptPanelProps) {
  if (loading || !task) {
    return (
      <Panel className={className} label="转录">
        <PanelHead>
          <PanelTabs label="转录视图" options={VIEWS} value={view} onChange={onView} />
        </PanelHead>
        <PanelBody busy>
          <TranscriptSkeleton />
        </PanelBody>
      </Panel>
    );
  }
  return (
    <LoadedTranscript
      task={task}
      view={view}
      onView={onView}
      {...(className === undefined ? {} : { className })}
      translateLang={translateLang}
      onTranslateLang={onTranslateLang}
      user={user}
    />
  );
}

function LoadedTranscript({
  task,
  view,
  onView,
  className,
  translateLang,
  onTranslateLang,
  user,
}: Omit<TranscriptPanelProps, "task" | "loading"> & { task: TaskDetail }) {
  const client = useQueryClient();
  const toast = useToast();
  const { seek } = usePlayback();

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const documentHandle = useRef<TranscriptHandle | null>(null);

  // 保存时要用**此刻**的 content_revision 与 segments，而不是打开编辑器那一刻的。
  // 轮询可能在编辑期间更新了任务；用旧值发出去就是一次注定的 409。
  const latest = useRef(task);
  latest.current = task;

  const segments = task.segments ?? [];

  const chapters = useMemo(
    () => [...(task.chapters ?? [])].sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0)),
    [task.chapters],
  );

  /**
   * 搜索的「行」。
   *
   * 转录与字幕：一行 = 一条片段，row 就是片段下标。
   * 章节：一张卡有标题和摘要两段可搜的文字，编码成 `下标×2`（标题）与
   *       `下标×2+1`（摘要），于是三个视图共用同一套「一行一段文本」的模型。
   *
   * ⚠ 必须 memo：它是命中计算的输入，每渲染换一次身份就会把命中重算一遍，
   * 顺带把「当前第几处」重置回第一处——翻译分批回填时这会让搜索光标乱跳。
   */
  const rows = useMemo(() => {
    if (view === "chapters") {
      const list: string[] = [];
      for (const chapter of chapters) {
        // 与渲染出来的文字逐字一致，否则命中位置会错开一段。
        list.push(chapter.title || "未命名章节");
        list.push(String(chapter.summary || ""));
      }
      return list;
    }
    return segments.map((segment) => String(segment.text || ""));
  }, [view, chapters, segments]);

  const onExpand = useCallback((key: string) => {
    setExpanded((current) => (current.has(key) ? current : new Set(current).add(key)));
  }, []);

  /** 把某一行带进视野。转录走 T3a 的 revealSegment（它会顺带展开折叠段落）。 */
  const reveal = useCallback(
    (row: number) => {
      if (view === "transcript") {
        documentHandle.current?.revealSegment(row);
        return;
      }
      const target = view === "chapters" ? Math.floor(row / 2) : row;
      const node = rootRef.current?.querySelector<HTMLElement>(`[data-row="${target}"]`);
      if (!node) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      node.scrollIntoView({
        block: "center",
        behavior: reduced || document.hidden ? "auto" : "smooth",
      });
    },
    [view],
  );

  const search = useTranscriptSearch({ rows, reveal, rootRef });

  const onToggleExpand = useCallback((key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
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

  const searchPlaceholder =
    view === "transcript"
      ? segments.length
        ? `搜索 ${segments.length} 条转录`
        : "搜索转录内容"
      : view === "subtitles"
        ? "搜索逐句字幕"
        : "搜索章节";

  /**
   * 译文显不显示，两个条件缺一不可：服务端存的偏好是「显示」，**并且**存的那份
   * 译文正是当前选定的语言。少了第二条，用户把目标语言从英文切成日语之后，
   * 屏幕上仍然挂着一整篇英文译文却标着「日本語」（老实现在 detail.js:1972
   * 专门处理过这一条）。
   */
  const showTranslation = translationVisible(
    task.translation_visible,
    task.translation_lang,
    translateLang,
  );


  let body: ReactNode;
  if (!segments.length) {
    body = (
      <p className={styles.empty}>
        {task.status === "success"
          ? "这条任务成功了，但没有产出任何转录片段。请确认媒体里有清晰的语音。"
          : statusExplanation(task)}
      </p>
    );
  } else if (view === "subtitles") {
    body = (
      <ol className={styles.subtitles} aria-label="逐句字幕">
        {segments.map((segment, index) => (
          <li key={index} className={styles.subtitleRow} data-row={index}>
            <Timestamp seconds={Number(segment.start) || 0} className={styles.subtitleTime} />
            <span className={styles.subtitleText}>
              {search.decorate(String(segment.text || ""), index)}
            </span>
          </li>
        ))}
      </ol>
    );
  } else if (view === "chapters") {
    body = !chapters.length ? (
      <p className={styles.empty}>
        这条任务还没有章节。到右侧「AI 笔记」里生成一次，章节会和笔记一起出现。
      </p>
    ) : (
      <ol className={styles.chapters} aria-label="章节">
        {chapters.map((chapter: Chapter, index) => (
          <li key={index} className={styles.chapter} data-row={index}>
            <Timestamp seconds={Number(chapter.start) || 0}>
              {search.decorate(chapter.title || "未命名章节", index * 2)}
            </Timestamp>
            {chapter.summary ? (
              <p className={styles.chapterSummary}>
                {search.decorate(chapter.summary, index * 2 + 1)}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
    );
  } else {
    body = (
      <TranscriptDocument
        segments={segments}
        paragraphs={task.paragraphs ?? null}
        translations={task.translations ?? []}
        showTranslation={showTranslation}
        translationLang={task.translation_lang}
        decorate={search.decorate}
        expanded={expanded}
        onToggleExpand={onToggleExpand}
        onExpand={onExpand}
        editingIndex={editingIndex}
        onEdit={setEditingIndex}
        onCloseEditor={onCloseEditor}
        onSaveSegment={onSaveSegment}
        onCopy={onCopy}
        onSeek={onSeek}
        handleRef={documentHandle}
      />
    );
  }

  return (
    <Panel
      // 搜索态是**面板级**的：搜索一打开就要让搜索框把 tab 挤掉（任何宽度都让），
      // 而 tab 与工具是面板头里的两个兄弟节点，只能由它们共同的祖先把状态传下来。
      className={cx(className, search.open && styles.searchOpen)}
      label="转录"
    >
      <PanelHead>
        <span className={styles.headTabs}>
          <PanelTabs label="转录视图" options={VIEWS} value={view} onChange={onView} />
        </span>
        {/* 「64 句」不在这一行上了：它是任务的事实，不是这块内容的控件，
            现在跟「已完成 · 本地文件 · 8 分钟」排在顶栏的副标题里
            （见 detail/DetailTopBar.tsx）。它原本是这一行上唯一一段
            会跟控件抢宽度的静态文字，搬走之后这一行才可能只有一种形态。 */}
        <span className={styles.headSpacer} />
        {segments.length ? (
          <TranscriptTools
            task={task}
            search={search}
            searchPlaceholder={searchPlaceholder}
            lang={translateLang}
            onLang={onTranslateLang}
            user={user}
          />
        ) : null}
      </PanelHead>
      <PanelBody>
        <div
          ref={rootRef}
          className={styles.panelRoot}
          /* 「仅显示命中段落」。用 CSS 的 :has() 按「这一行里有没有 <mark>」隐藏，
             不需要把命中集合再推一遍给上百个段落当 prop。 */
          data-filter-hits={
            search.filter && search.query && search.hits.length ? "true" : undefined
          }
          data-searching={search.query ? "true" : undefined}
        >
          {body}
        </div>
      </PanelBody>
    </Panel>
  );
}
