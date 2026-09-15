/**
 * 一张知识卡片 + 它的就地编辑器。
 *
 * ── 为什么 memo ─────────────────────────────────────────────────────────
 * 一张 300 节点的图，选中一个节点若要重画 300 张卡，指针一动就掉帧。这里靠
 * `memo` + 稳定的回调（面板那边全部 useCallback）把重画限制在真正变了的那两张。
 * 拖动过程中连 state 都不动——面板直接写这张卡的 `style.transform`，
 * 松手才提交一次（见 MindmapPanel 的 startCardDrag）。
 *
 * ── 编辑器为什么带自己的 state ──────────────────────────────────────────
 * 受控到面板去的话，每敲一个字整棵树重渲染。这里输入只活在这张卡里，
 * 同时把当前值同步进 `draftRef`——轮询发现笔记变了要重建整棵树时，
 * 靠它把用户刚敲的字抢救成一条覆盖层（旧实现 `mmFlushEdit` 的意思）。
 */
import { memo, useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { Timestamp } from "../detail/Timestamp";
import { cx } from "../lib/cx";
import type { NodeLayout } from "./mindmapLayout";
import { TEXT_MAX, TITLE_MAX, type EditDraft } from "./mindmapState";
import type { MindmapTreeNode } from "./mindmapTree";
import type { EditDraftRef } from "./useMindmap";
import styles from "./mindmap.module.css";

export interface MindmapCardProps {
  node: MindmapTreeNode;
  layout: NodeLayout;
  density: "full" | "titles";
  selected: boolean;
  collapsed: boolean;
  editing: boolean;
  /** 这个节点被用户改写过，「恢复原文」才有意义。 */
  customized: boolean;
  draftRef: EditDraftRef;
  onSelect: (node: MindmapTreeNode) => void;
  onToggle: (node: MindmapTreeNode) => void;
  onEdit: (node: MindmapTreeNode) => void;
  onCommit: (node: MindmapTreeNode, draft: EditDraft) => void;
  onCancelEdit: () => void;
  onRestore: (node: MindmapTreeNode) => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>, node: MindmapTreeNode) => void;
  /** 跳时间之前要先把播放器露出来（单栏下还要切回左栏）。 */
  onBeforeSeek: () => void;
}

function CardImpl({
  node,
  layout,
  density,
  selected,
  collapsed,
  editing,
  customized,
  draftRef,
  onSelect,
  onToggle,
  onEdit,
  onCommit,
  onCancelEdit,
  onRestore,
  onDragStart,
  onBeforeSeek,
}: MindmapCardProps) {
  const showText = density === "full" && Boolean(node.text) && node.text !== node.label;
  return (
    <article
      className={styles.card}
      data-node-id={node.id}
      data-type={node.type}
      data-selected={selected ? "true" : undefined}
      data-editing={editing ? "true" : undefined}
      tabIndex={0}
      aria-label={`${node.kind}：${node.label}`}
      style={{ transform: `translate(${layout.x}px, ${layout.y}px)` }}
      onPointerDown={(event) => onDragStart(event, node)}
      onClick={(event) => {
        if (editing) return;
        if ((event.target as HTMLElement).closest("button,input,textarea,a")) return;
        onSelect(node);
      }}
      onDoubleClick={(event) => {
        if (!editing && !(event.target as HTMLElement).closest("button,input,textarea,a")) onEdit(node);
      }}
      onKeyDown={(event) => {
        if (editing || (event.target as HTMLElement).closest("button,input,textarea,a")) return;
        if (event.key === "F2") {
          event.preventDefault();
          onEdit(node);
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(node);
          return;
        }
        if (!node.childCount) return;
        if (event.key === "ArrowRight" && collapsed) {
          event.preventDefault();
          onToggle(node);
        } else if (event.key === "ArrowLeft" && !collapsed) {
          event.preventDefault();
          onToggle(node);
        }
      }}
    >
      <div className={styles.cardHead}>
        {/* 角标是灰底墨字，不上饱和色：配给制下的饱和色留给主操作与选中态。 */}
        <span className={styles.kind}>{node.kind}</span>
        {node.childCount ? (
          <button
            type="button"
            className={styles.fold}
            data-press="lift"
            aria-expanded={!collapsed}
            aria-label={`${collapsed ? "展开" : "收起"} ${node.label} 的 ${node.childCount} 个子节点`}
            onClick={(event) => {
              event.stopPropagation();
              onToggle(node);
            }}
          >
            {collapsed ? `+${node.childCount}` : "−"}
          </button>
        ) : null}
      </div>

      {editing ? (
        <NodeEditor
          node={node}
          allowText={true}
          customized={customized}
          draftRef={draftRef}
          onCommit={onCommit}
          onCancel={onCancelEdit}
          onRestore={onRestore}
        />
      ) : (
        <>
          <h3 className={styles.cardTitle}>{node.label}</h3>
          {showText ? <p className={styles.cardText}>{node.text}</p> : null}
          <div className={styles.cardFoot}>
            {/* 时间戳复用全站唯一的那一个外观与 seek 契约。捕获阶段先把播放器
                露出来，再让 Timestamp 自己的 onClick 去 seek。 */}
            <span className={styles.timeSlot} onClickCapture={onBeforeSeek}>
              <Timestamp seconds={node.time} index={node.segmentIndex} density="compact" />
            </span>
            {/* 「编辑」用 display 切换而不是 opacity：opacity:0 在触屏上等于
                永远点不到（审计 D1），契约测试也禁掉了那种写法。 */}
            <button
              type="button"
              className={styles.edit}
              data-press="lift"
              onClick={(event) => {
                event.stopPropagation();
                onEdit(node);
              }}
            >
              编辑
            </button>
          </div>
        </>
      )}
    </article>
  );
}

export const MindmapCard = memo(CardImpl);

/* ── 就地编辑 ──────────────────────────────────────────────────────────── */

function NodeEditor({
  node,
  allowText,
  customized,
  draftRef,
  onCommit,
  onCancel,
  onRestore,
}: {
  node: MindmapTreeNode;
  allowText: boolean;
  customized: boolean;
  draftRef: EditDraftRef;
  onCommit: (node: MindmapTreeNode, draft: EditDraft) => void;
  onCancel: () => void;
  onRestore: (node: MindmapTreeNode) => void;
}) {
  const [label, setLabel] = useState(() => draftRef.current?.id === node.id ? draftRef.current.label : node.label);
  const [text, setText] = useState(() => draftRef.current?.id === node.id ? draftRef.current.text : node.text ?? "");
  const titleRef = useRef<HTMLInputElement | null>(null);
  const fieldId = useId();

  useEffect(() => {
    draftRef.current = { id: node.id, label, text };
  }, [draftRef, node.id, label, text]);

  useEffect(() => {
    titleRef.current?.focus();
    titleRef.current?.select();
  }, []);

  const commit = () => onCommit(node, { label, text: allowText ? text : node.text });

  // Esc 必须 stopPropagation：这张卡可能正躺在全屏覆盖层里，
  // 不拦住的话一次 Esc 会连编辑带全屏一起关掉。
  const onKeyDown = (event: { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault: () => void; stopPropagation: () => void }, multiline: boolean) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      draftRef.current = null;
      onCancel();
      return;
    }
    if (event.key !== "Enter") return;
    // 正文里回车是换行，要 ⌘/Ctrl+Enter 才提交；标题里回车直接提交。
    if (!multiline || event.metaKey || event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      commit();
    }
  };

  return (
    <div className={styles.editor} onPointerDown={(event) => event.stopPropagation()}>
      <label className={styles.editorLabel} htmlFor={`${fieldId}-title`}>
        标题
      </label>
      <input
        id={`${fieldId}-title`}
        ref={titleRef}
        className={styles.editorInput}
        value={label}
        maxLength={TITLE_MAX}
        onChange={(event) => setLabel(event.target.value)}
        onKeyDown={(event) => onKeyDown(event, false)}
      />
      {allowText ? (
        <>
          <label className={styles.editorLabel} htmlFor={`${fieldId}-text`}>
            完整讲解
          </label>
          <textarea
            id={`${fieldId}-text`}
            className={styles.editorArea}
            value={text}
            rows={4}
            maxLength={TEXT_MAX}
            placeholder="补充依据、例子与结论"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => onKeyDown(event, true)}
          />
        </>
      ) : null}
      <p className={cx(styles.editorCount, "mono")}>
        {label.length}/{TITLE_MAX}
        {allowText ? ` · ${text.length}/${TEXT_MAX}` : ""}
      </p>
      <div className={styles.editorActions}>
        <button type="button" className={styles.editorPrimary} data-press="lift" onClick={commit}>
          保存
        </button>
        <button
          type="button"
          className={styles.editorGhost}
          data-press="lift"
          onClick={() => {
            draftRef.current = null;
            onCancel();
          }}
        >
          取消
        </button>
        {customized ? (
          <button
            type="button"
            className={styles.editorGhost}
            data-press="lift"
            onClick={() => {
              draftRef.current = null;
              onRestore(node);
            }}
          >
            恢复原文
          </button>
        ) : null}
      </div>
      <p className={styles.editorHint}>
        {allowText ? "⌘/Ctrl+Enter 保存 · Esc 取消" : "Enter 保存 · Esc 取消"}
      </p>
    </div>
  );
}
