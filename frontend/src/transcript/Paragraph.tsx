/**
 * 一个阅读段落。
 *
 * 这是全页面重渲染代价最高的组件（一条长转录有上百个），所以它是 `memo` 的，
 * 而且**每一个 prop 都被刻意压成原始值**：
 *   · 「光标在不在我这一段」压成 `cursorIndex: number | null`
 *   · 「我这一段的译文」压成一个已经拼好的字符串
 *   · 「有没有在编辑我这一段」压成 `editingIndex: number | null`
 * 于是移动光标只重渲染两段（离开的和进入的），译文分批回填只重渲染被那 16 条
 * 覆盖到的两三段 —— 而不是老实现的整棵树 `replaceChildren`（审计 H1/H3）。
 *
 * 播放跟随高亮**不在这里**：它由 useHighlight 直接写 `data-active` 属性，
 * React 不知道那个属性的存在，因此重渲染也不会把它擦掉。
 */
import { memo, useEffect, useRef, type ReactNode } from "react";

import { Button } from "../components/Button";
import { Timestamp } from "../detail/Timestamp";
import { formatTimecode } from "../detail/format";
import { cx } from "../lib/cx";
import { collapsible as isCollapsible, type ReadingParagraph } from "./grouping";
import { sentenceAtPoint } from "./hitTest";
import { languageBadge } from "./translate";
import { SegmentEditor } from "./SegmentEditor";
import styles from "./transcript.module.css";

/**
 * T3b 的搜索扩展点：把一句话的文本换成带 `<mark>` 的节点。
 *
 * 必须是稳定引用（useCallback），否则 memo 会失效、每次渲染都重建全部段落。
 * 刻意做成「返回 ReactNode」而不是老实现那种 TreeWalker 就地改文本节点
 * （审计 H4）：后者会把 React 管理的 DOM 改得面目全非，下一次重渲染时
 * React 与真实 DOM 就对不上了。
 */
export type SentenceDecorator = (text: string, segmentIndex: number) => ReactNode;

export const plainSentence: SentenceDecorator = (text) => text;

export interface ParagraphProps {
  paragraph: ReadingParagraph;
  /** 键盘光标落在本段的哪一句上。null = 光标不在本段，本段全部元素不可 Tab。 */
  cursorIndex: number | null;
  expanded: boolean;
  /** 本段译文（T3b 填）。空串 = 不显示译文行。 */
  translation: string;
  /** 译文语言标签，供读屏与断字使用。 */
  translationLang: string | null;
  /** 正在编辑本段的哪一句。null = 本段没有编辑器。 */
  editingIndex: number | null;
  decorate: SentenceDecorator;
  onSeek: (seconds: number, index: number) => void;
  onCursor: (index: number) => void;
  onEdit: (index: number) => void;
  onCloseEditor: () => void;
  onSaveSegment: (index: number, text: string) => Promise<unknown>;
  onCopy: (paragraph: ReadingParagraph) => void;
  onToggleExpand: (key: string) => void;
}

function ParagraphView({
  paragraph,
  cursorIndex,
  expanded,
  translation,
  translationLang,
  editingIndex,
  decorate,
  onSeek,
  onCursor,
  onEdit,
  onCloseEditor,
  onSaveSegment,
  onCopy,
  onToggleExpand,
}: ParagraphProps) {
  const articleRef = useRef<HTMLElement | null>(null);
  const commits = useRef(0);
  useEffect(() => {
    // 与 TranscriptDocument 同一条契约的段落级形式：**播放跟随期间这个数字
    // 必须一动不动**。它是可观测的——真实浏览器里用 MutationObserver 盯住
    // 转录子树，播放时若出现 data-commits 的变更，就说明高亮又走回 React 了。
    commits.current += 1;
    articleRef.current?.setAttribute("data-commits", String(commits.current));
  });

  // 折叠只留给**超长段**（>20 句）。上一版按字数判（280 字），在真实转录上
  // 等于「全部折叠」——实测 38 段全折，正文只露不到四成。见 grouping.ts。
  const collapsible = isCollapsible(paragraph);
  const owned = cursorIndex !== null;
  /** roving tabindex：只有光标所在的这一段是可 Tab 的。 */
  const tab = owned ? 0 : -1;
  const editing = editingIndex !== null;
  const editTarget = cursorIndex ?? paragraph.firstIndex;
  const editSegment = paragraph.items.find((item) => item.index === editingIndex);

  return (
    <article
      ref={articleRef}
      className={styles.paragraph}
      data-para={paragraph.key}
      /* 「光标 / 最后点中的那一段」。段落工具条只长在它上面（见
         transcript.module.css 的 .tools）——切的是 display 不是 opacity，
         所以其余段落里那两颗按钮既不占位也点不到。
         ⚠ 名字刻意不叫 data-active：那个属性归 useHighlight 管（「正在播这一段」），
         由它直接写 DOM、React 不参与；两者同名会互相擦掉。 */
      data-cursor={owned ? "true" : undefined}
      data-collapsed={collapsible && !expanded ? "true" : undefined}
      /* 正文里除了句子本身，还有大片「看起来是正文、点下去没反应」的空白：
         行末那一小截、句子之间的字距、段落的内边距，以及**左边那条 56px 的
         时间戳栏**。实测按 6×3px 网格取样（审计 N / ux-audit/fix-d/d-hit.log）：
         把兜底只挂在 <p> 上时仍有 23% 的点落空，其中三分之二正落在时间戳栏
         里——那一栏在屏幕上就是这一段的一部分，点它却什么都不会发生。

         所以兜底挂在整行（<article>）上，换算成「最近的一句」。
         `data-hit-fallback` 是这条兜底的**可观测形式**：契约测试与浏览器探针
         都按它统计「这个像素点下去会不会跳」，而不是只看 closest('[data-seg]')
         —— 后者会把已经修好的像素继续算成落空。 */
      data-hit-fallback="sentence"
      onClick={(event) => {
        const target = event.target as HTMLElement;
        // 点在句子上：那一句自己的 onClick 已经处理过了，不要跳两次。
        if (target.closest("[data-seg]")) return;
        // 控件与编辑器归它们自己：时间戳、段落工具条、行内编辑器里的
        // 任何一次点击都不该顺带把播放头挪走。
        if (target.closest('button,a,input,textarea,select,[role="button"],[data-segment-editor]')) {
          return;
        }
        // 用户在划词选文：这不是一次「跳到这一刻」。
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed) return;
        const index = sentenceAtPoint(event.currentTarget, event.clientX, event.clientY);
        if (index === null) return;
        const item = paragraph.items.find((entry) => entry.index === index);
        if (!item) return;
        onSeek(Number(item.segment.start) || 0, index);
      }}
    >
      <Timestamp
        seconds={paragraph.start}
        className={styles.paragraphTime}
        tabIndex={tab}
      />

      {/* 点空白的兜底挂在外层 <article> 上（见那里的 onClick），
          这样时间戳栏与段落内边距也一并接住。 */}
      <p className={styles.text}>
        {paragraph.items.map(({ segment, index }) => (
          <span
            key={index}
            // span 而不是 button：<button> 不能在行内文本里跨行断开，
            // 一句话被挤到行尾就会整句掉到下一行，段落会变成锯齿状。
            role="button"
            tabIndex={index === cursorIndex ? 0 : -1}
            data-seg={index}
            className={styles.sentence}
            // 空格刻意**不**绑定：它在全站是播放/暂停，而阅读转录时手指就停在
            // 空格上。Enter 跳转、F2 编辑，两者都写进 aria-keyshortcuts。
            aria-keyshortcuts="Enter F2"
            onFocus={() => onCursor(index)}
            onClick={() => onSeek(Number(segment.start) || 0, index)}
            onDoubleClick={(event) => {
              // 鼠标用户的老习惯，保留。它是三条入口里的一条，不再是唯一一条。
              event.preventDefault();
              onEdit(index);
            }}
          >
            {decorate(String(segment.text || ""), index)}
          </span>
        ))}
      </p>

      {translation ? (
        <div className={styles.translation}>
          {/* 语种小片。写法与面板头上那颗翻译按钮共用 languageBadge——
              同一个语言在这一页只该有一种写法（中 / EN / 日 / 한）。
              读屏不必念它：lang 属性已经把语言说给了朗读引擎，念一遍只是噪音；
              语言不明时整枚小片不出现，左边那条墨线已经说清了从属关系。 */}
          {translationLang ? (
            <span className={cx(styles.translationTag, "mono")} aria-hidden="true">
              {languageBadge(translationLang)}
            </span>
          ) : null}
          <p
            className={styles.translationText}
            {...(translationLang ? { lang: translationLang } : {})}
          >
            {translation}
          </p>
        </div>
      ) : null}

      {editing && editSegment ? (
        <SegmentEditor
          index={editSegment.index}
          start={Number(editSegment.segment.start) || 0}
          initialText={String(editSegment.segment.text || "")}
          onSave={(text) => onSaveSegment(editSegment.index, text)}
          onClose={onCloseEditor}
        />
      ) : null}

      {/* 段落工具条。**不靠 hover 显形**（审计 D1：老实现是 opacity:0 +
          :hover，触屏上永久点不到）。显隐由段落上的 data-cursor / data-active
          两个状态属性驱动，切的是 display——于是「不在这一段上」时它既不占位
          也点不到，而不是「看不见但仍然在」。触屏点一句话就会让那一句取得焦点，
          走的是与鼠标、键盘完全相同的一条路。 */}
      <div className={styles.tools}>
        {owned && !editing ? (
          <Button
            variant="secondary"
            size="sm"
            className={styles.toolPill}
            tabIndex={tab}
            onClick={() => onEdit(editTarget)}
          >
            编辑这句 {formatTimecode(
              paragraph.items.find((item) => item.index === editTarget)?.segment.start ?? 0,
            )}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          className={styles.toolPill}
          tabIndex={tab}
          onClick={() => onCopy(paragraph)}
        >
          复制本段
        </Button>
        {collapsible ? (
          <Button
            variant="secondary"
            size="sm"
            className={styles.toolPill}
            tabIndex={tab}
            aria-expanded={expanded}
            onClick={() => onToggleExpand(paragraph.key)}
          >
            {expanded ? "收起段落" : "展开段落"}
          </Button>
        ) : null}
      </div>
    </article>
  );
}

export const Paragraph = memo(ParagraphView);
