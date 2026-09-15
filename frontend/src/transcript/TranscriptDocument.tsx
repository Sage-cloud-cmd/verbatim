/**
 * 转录正文。
 *
 * ── 键盘 / 触屏 / 鼠标三者等价 ────────────────────────────────────────────
 *
 * 老实现里这一块对键盘和触屏是**完全不可用**的（审计 E1/E2/E3）：句子是没有
 * tabindex 的 `<span>`，跳转靠 onclick、编辑靠 ondblclick、提示只写在 title 里。
 * 键盘用户聚焦不到任何一句话，触屏用户既没有双击语义也看不到 title。
 *
 * 新版对「跳转」和「编辑」各给出三条对等的路径：
 *
 *              跳转到这一句                进入编辑
 *   鼠标       单击句子                    双击句子 / 点「编辑这句」
 *   触屏       轻点句子                    点段落工具条上的「编辑这句」
 *   键盘       Enter                       F2
 *
 * 「编辑这句」按钮只长在**光标所在的那一段**上，标签带着目标句的时间码
 * （「编辑这句 03:12」），所以三种输入方式看到的是同一个可见控件，
 * 而不是一条只有鼠标用户知道的隐藏手势。
 *
 * ── 焦点管理：roving tabindex ────────────────────────────────────────────
 *
 * 一条长转录有上千句。若每句都是 Tab 停靠点，键盘用户要按上千次才能走出正文，
 * 这跟「聚焦不到」一样糟。所以同一时刻**只有光标所在的那一段**可 Tab，
 * 段内是 5 个停靠点：
 *
 *   段落时间戳 → 光标句 → 编辑这句 → 复制本段 → 展开段落
 *
 * 无论转录多长，穿过正文都只要 5 次 Tab。段内换句用 ↑/↓，换段用 PageUp/PageDown，
 * Home/End 到首尾。
 *
 * ⚠ 空格刻意**不**绑定在句子上：它在全站是播放/暂停，而读转录时手就停在空格上。
 *   代价是 role="button" 的默认语义少了一半，所以每句都写了
 *   `aria-keyshortcuts="Enter F2"`，正文上方另有一段读屏可读的操作说明
 *   （`#transcript-keys`，本文件底部）。
 *
 * ── 那段操作说明为什么看不见了 ────────────────────────────────────────
 *
 * 它原来是正文上沿一整行常驻小字。这一行读一次就再也不需要，却和面板头、
 * 工具条一起把正文压到只剩九句话。现在它只留给读屏（aria-describedby 的落点
 * 必须真的存在），看得见的那一份收进面板头上那颗键盘按钮的提示气泡里——
 * 而且那一份还会按平台能力增减（B 站没有 ←/→），比这段固定文本更准。
 *
 * ── 播放跟随高亮 ─────────────────────────────────────────────────────────
 *
 * 不走 React。见 useHighlight.ts。本文件为此提供两样东西：
 *   · 每句 `data-seg`、每段 `data-para`，供高亮做**一次** querySelector；
 *   · `data-commits` —— 提交计数器。这是一条**设计契约的可观测形式**：
 *     播放跟随期间这个数字必须一动不动。它变了就说明有人把播放位置接回了
 *     React state，那正是审计 H5 记的那条性能缺陷。
 */
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from "react";

import type { Segment } from "../api/detail";
import {
  collapsible as isCollapsible,
  groupSegments,
  segmentStarts,
  type ReadingParagraph,
} from "./grouping";
import { Paragraph, plainSentence, type SentenceDecorator } from "./Paragraph";
import { usePlaybackHighlight } from "./useHighlight";
import styles from "./transcript.module.css";

/** 供 T3b（搜索）驱动正文的最小接口。 */
export interface TranscriptHandle {
  /**
   * 把某一句带进视野。命中落在折叠段落里时先展开——否则 line-clamp 会把它
   * 藏在裁掉的行里，用户看到「找到了 3/18」却什么也没变。
   */
  revealSegment: (index: number, options?: { focus?: boolean }) => void;
  /** 当前键盘光标所在的片段下标。 */
  cursor: () => number;
  /**
   * 收起「选中的这一句」（面板底部那条操作条据此消失）。
   * 必须由正文来收：选中态住在这里，面板层单方面把自己那份置空的话，
   * 用户再点**同一句**时这里什么都没变，操作条就再也回不来了。
   */
  clearSelection: () => void;
  /**
   * 回到正在播的这一句：把它滚到阅读区上 1/3 的锚点上。
   * 返回 false 表示此刻还没有活动句（没开始播）。
   * 面板头那颗「回到播放处」和 `.` 快捷键走的都是这一条。
   */
  scrollToActive: () => boolean;
}

/**
 * 「用户此刻选中的是哪一句」。面板底部那条操作条就作用在它上面。
 *
 * 它是**交互产生的**，不是光标的初值：键盘光标一上来就落在第 0 句（roving
 * tabindex 需要一个起点），若直接照它渲染操作条，一进详情页第一段下面就挂着
 * 一条按钮，像被钉死在那儿。所以只有真的点过／聚焦过某一句才会有值。
 */
export interface TranscriptSelection {
  /** 选中的那一句在 segments 里的下标。 */
  index: number;
  /** 那一句的起点秒，用来在操作条上显示时间戳。 */
  start: number;
  /** 它所在的段落——「复制本段 / 展开段落」作用的对象。 */
  paragraph: ReadingParagraph;
  /** 这一段长到需要折叠吗（>20 句）。 */
  collapsible: boolean;
}

export interface TranscriptDocumentProps {
  segments: readonly Segment[];
  /** 任务里存的 AI 语义断点。空则跑本地 DP。 */
  paragraphs: readonly number[] | null;
  /** 逐句译文，下标与 segments 对齐（T3b 填）。 */
  translations: readonly string[];
  showTranslation: boolean;
  translationLang: string | null;
  /** T3b 的搜索标记扩展点。必须是稳定引用。 */
  decorate?: SentenceDecorator | undefined;
  expanded: ReadonlySet<string>;
  onExpand: (key: string) => void;
  editingIndex: number | null;
  onEdit: (index: number) => void;
  onCloseEditor: () => void;
  onSaveSegment: (index: number, text: string) => Promise<unknown>;
  /** 选中的句子变了（含变成「没有选中」）。面板层据此显示操作条。 */
  onSelect: (selection: TranscriptSelection | null) => void;
  /** 跳到某一刻。由面板层接到 seek 契约上。 */
  onSeek: (seconds: number) => void;
  /**
   * 此刻跟随是否生效。= 用户的长期开关 且 没有让位 且 不在行内编辑。
   * 由面板层算好传进来——「让位」要在面板头露出一颗按钮，那颗按钮住在上一层。
   */
  follow: boolean;
  /** 检测到用户自己滚动了。面板层据此进入让位态。 */
  onUserScroll: () => void;
  handleRef?: Ref<TranscriptHandle> | undefined;
}

export function TranscriptDocument({
  segments,
  paragraphs,
  translations,
  showTranslation,
  translationLang,
  decorate = plainSentence,
  expanded,
  onExpand,
  editingIndex,
  onEdit,
  onCloseEditor,
  onSaveSegment,
  onSelect,
  onSeek,
  follow,
  onUserScroll,
  handleRef,
}: TranscriptDocumentProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState(0);
  // 光标有初值（0），「选中」没有：见 TranscriptSelection 的说明。
  const [engaged, setEngaged] = useState(false);

  const grouped = useMemo(() => groupSegments(segments, paragraphs), [segments, paragraphs]);
  const starts = useMemo(() => segmentStarts(segments), [segments]);
  const ends = useMemo(
    () => segments.map((segment, i) => Number(segment.end) || (starts[i] ?? 0)),
    [segments, starts],
  );

  /**
   * 「用户选中了这一句」。段落的 onFocus 只在真实聚焦时触发（点、Tab、
   * focusSegment），所以这里是唯一会把 engaged 置位的地方——渲染初值不会。
   */
  const selectSegment = useCallback((index: number) => {
    setCursor(index);
    setEngaged(true);
  }, []);

  /** 片段下标 → 它所属段落的 key。光标归属与搜索跳转都要 O(1) 查到段。 */
  const ownerKey = useMemo(() => {
    const map: string[] = new Array<string>(segments.length).fill("");
    for (const paragraph of grouped) {
      for (const item of paragraph.items) map[item.index] = paragraph.key;
    }
    return map;
  }, [grouped, segments.length]);
  // 跟随的回调必须是稳定引用（换一次身份就重订阅一次播放位置），
  // 所以映射表走 ref 而不是进依赖。
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;

  /** 片段下标 → 它所属段落的 key。跟随进折叠段时要用它展开那一段。 */
  const expandOwner = useCallback(
    (index: number) => {
      const key = ownerKeyRef.current[index];
      if (key) onExpand(key);
    },
    [onExpand],
  );

  // 编辑期间关掉自动滚动：正在改字的时候被滚走，光标就跑出视野了。
  const highlight = usePlaybackHighlight({
    rootRef,
    starts,
    ends,
    follow: follow && editingIndex === null,
    onUserScroll,
    // 跟随走进一个被折叠的段落时把它展开。搜索路径（revealSegment）一直有
    // 这一步，跟随路径漏了——于是「滚到了正确的位置，屏幕上却什么都看不见」，
    // 因为那一句正落在 max-height 裁掉的行里。
    onEnter: expandOwner,
  });

  // 段落断点变了（智能分段、保存片段）之后 React 会换掉整批 <article>，
  // 写在 DOM 属性上的高亮不会自己回来，补贴一次。
  // 跟随展开超长段也会改变高度；等展开提交后再校锚点，不能用折叠时的矩形滚动。
  useEffect(() => {
    highlight.reapply();
  }, [grouped, expanded, highlight]);

  const commits = useRef(0);
  useEffect(() => {
    // 没有依赖数组 = 每次提交后都跑一次，因此这个数字就是本组件的提交次数。
    commits.current += 1;
    rootRef.current?.setAttribute("data-commits", String(commits.current));
  });

  const focusSegment = useCallback((index: number) => {
    rootRef.current?.querySelector<HTMLElement>(`[data-seg="${index}"]`)?.focus();
  }, []);

  /* ── 编辑器关掉之后，焦点回到那一句 ─────────────────────────────────
   *
   * 实测（审计 G3）：F2 打开编辑器 → Esc 关掉 → `document.activeElement` 变成
   * `<body>`。此后 ↑/↓ 换句、Enter 跳转、F2 再编辑**全部落空**，因为那套键
   * 绑在句子上（见 onKeyDown：焦点不在 `[data-seg]` 上就直接交给别人）；
   * 空格也一样，它要求焦点不在输入控件里、而 body 上没有任何东西接得住
   * 「我刚才在读第几句」。键盘用户按一次 Esc 就掉出了整条阅读动线，
   * 只能用鼠标再点一下才能回来——那正是键盘路径存在的理由被抵消掉的时刻。
   *
   * ⚠ 只在焦点**确实无处可去**时接管（编辑器被卸载后 activeElement 会落到
   *   body）。用户如果在关闭的同时把焦点交给了别的控件（点了面板头上的搜索），
   *   抢回来就是另一种打断。
   */
  const previousEditing = useRef<number | null>(editingIndex);
  useEffect(() => {
    const from = previousEditing.current;
    previousEditing.current = editingIndex;
    if (editingIndex !== null || from === null) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    focusSegment(from);
  }, [editingIndex, focusSegment]);

  const reveal = useCallback(
    (index: number, options?: { focus?: boolean }) => {
      const key = ownerKey[index];
      if (key) onExpand(key);
      const node = rootRef.current?.querySelector<HTMLElement>(`[data-seg="${index}"]`);
      if (!node) return;
      if (options?.focus) node.focus();
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      node.scrollIntoView({
        block: "center",
        behavior: reduced || document.hidden ? "auto" : "smooth",
      });
    },
    [ownerKey, onExpand],
  );

  useImperativeHandle(
    handleRef,
    () => ({
      revealSegment: reveal,
      cursor: () => cursor,
      clearSelection: () => setEngaged(false),
      scrollToActive: highlight.scrollToActive,
    }),
    [reveal, cursor, highlight],
  );

  const seekTo = useCallback(
    (seconds: number, index: number) => {
      // 先把高亮钉住再跳：播放器回报新位置最多要 250ms，等它就会有半秒空窗。
      // 刻意不走 seek(seconds, index) 的 index 参数——那条路会把 activeIndex
      // 推进 React context，于是每一个 <Timestamp> 消费者都要重渲染一次。
      highlight.setActive(index);
      setCursor(index);
      setEngaged(true);
      onSeek(seconds);
    },
    [highlight, onSeek],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const raw = target?.getAttribute?.("data-seg");
      if (raw === null || raw === undefined) return; // 焦点不在句子上，交给别人
      const index = Number(raw);
      if (!Number.isInteger(index)) return;

      const last = segments.length - 1;
      const clamp = (value: number) => Math.max(0, Math.min(last, value));
      const paragraphStep = (direction: 1 | -1) => {
        const key = ownerKey[index];
        let cursorAt = index;
        // 走到相邻段落的首句：先离开本段，再退回该段第一句。
        while (cursorAt >= 0 && cursorAt <= last && ownerKey[cursorAt] === key) {
          cursorAt += direction;
        }
        if (cursorAt < 0 || cursorAt > last) return clamp(direction > 0 ? last : 0);
        const nextKey = ownerKey[cursorAt];
        while (cursorAt > 0 && ownerKey[cursorAt - 1] === nextKey) cursorAt -= 1;
        return cursorAt;
      };

      let next: number | null = null;
      switch (event.key) {
        case "ArrowDown":
          next = clamp(index + 1);
          break;
        case "ArrowUp":
          next = clamp(index - 1);
          break;
        case "PageDown":
          next = paragraphStep(1);
          break;
        case "PageUp":
          next = paragraphStep(-1);
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = last;
          break;
        case "Enter": {
          event.preventDefault();
          const segment = segments[index];
          if (segment) seekTo(Number(segment.start) || 0, index);
          return;
        }
        case "F2":
          event.preventDefault();
          onEdit(index);
          return;
        case "Escape":
          // 收起操作条。光标不动——Esc 收的是「我要对这一句做点什么」这个意图，
          // 不是把键盘位置也一起丢掉。
          event.preventDefault();
          setEngaged(false);
          return;
        default:
          return;
      }
      event.preventDefault();
      // 直接 focus 目标节点：tabIndex 还是 -1 也能被 focus()，
      // 随后它的 onFocus 会把光标状态推过去，不必等一次渲染。
      focusSegment(next);
    },
    [segments, ownerKey, seekTo, onEdit, focusSegment],
  );

  const cursorOwner = ownerKey[cursor] ?? "";

  /**
   * 把选中的那一句报给面板层。
   *
   * 依赖里放的是 grouped 而不是某一个段落：保存片段、AI 重新分段都会换掉整棵
   * grouped，那时操作条拿着的旧段落对象就过期了（「复制本段」会复制到旧文本）。
   */
  useEffect(() => {
    if (!engaged || cursor < 0 || cursor >= segments.length) {
      onSelect(null);
      return;
    }
    const paragraph = grouped.find((item) => item.key === cursorOwner);
    if (!paragraph) {
      onSelect(null);
      return;
    }
    onSelect({
      index: cursor,
      start: starts[cursor] ?? 0,
      paragraph,
      collapsible: isCollapsible(paragraph),
    });
  }, [engaged, cursor, cursorOwner, grouped, starts, segments.length, onSelect]);

  // 卸载时收掉操作条：切到「逐句 / 章节」视图或换任务后，它不该还挂在那里。
  useEffect(() => () => onSelect(null), [onSelect]);

  if (!segments.length) return null;

  return (
    <div
      ref={rootRef}
      className={styles.document}
      data-transcript-root="true"
      role="group"
      aria-label="转录正文"
      aria-describedby="transcript-keys"
      onKeyDown={onKeyDown}
    >
      <p id="transcript-keys" className={styles.keyHint}>
        点一句话跳到那一刻。键盘：<kbd>↑</kbd>/<kbd>↓</kbd> 换句，
        <kbd>PgUp</kbd>/<kbd>PgDn</kbd> 换段，<kbd>Enter</kbd> 跳转，
        <kbd>F2</kbd> 编辑，<kbd>空格</kbd> 播放/暂停，<kbd>.</kbd> 回到正在播的这一句。
      </p>
      {grouped.map((paragraph) => {
        const translation = showTranslation
          ? paragraph.items
              .map((item) => translations[item.index] ?? "")
              .filter(Boolean)
              .join(" ")
          : "";
        return (
          <Paragraph
            key={paragraph.key}
            paragraph={paragraph}
            cursorIndex={paragraph.key === cursorOwner ? cursor : null}
            expanded={expanded.has(paragraph.key)}
            translation={translation}
            // 没有译文的段落把语言也压成 null。否则整轮翻译刚开始、task.translation_lang
            // 从 null 变成 'zh' 的那一刻，46 个段落会因为一个它们根本用不到的 prop
            // 全部重渲染一次（实测：改前首批 46 段，改后 2 段）。
            translationLang={translation ? translationLang : null}
            editingIndex={
              editingIndex !== null && ownerKey[editingIndex] === paragraph.key ? editingIndex : null
            }
            decorate={decorate}
            onSeek={seekTo}
            onCursor={selectSegment}
            onEdit={onEdit}
            onCloseEditor={onCloseEditor}
            onSaveSegment={onSaveSegment}
          />
        );
      })}
    </div>
  );
}
