/**
 * 片段行内编辑器。
 *
 * 老实现（static/detail.js:718 openEditor，已删除）有三处必须改掉：
 *   1. **唯一入口是 `ondblclick`**（审计 E2）。键盘用户进不去，触屏没有双击语义。
 *      新版把「进入编辑」抽成一个由外部触发的状态，鼠标双击只是其中一条路，
 *      键盘（F2）与触屏（段落工具条上的「编辑这句」）各有对等的一条。
 *   2. **放弃修改用 `window.confirm`**。改成行内的 ConfirmAction —— 与全站
 *      其余破坏性操作同一种形态，可样式化、不阻塞主线程、移动端表现一致。
 *   3. **空文本只发一条 toast**。改成字段级内联错误 + aria-invalid，
 *      错误就长在出错的那个框旁边。
 *
 * 保存走 useAsyncAction：老实现自己写了一句 `save.disabled=true`，
 * 但失败分支里要记得手动还原，漏一处按钮就永远禁用。
 */
import { useEffect, useRef, useState } from "react";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useEnterSubmit } from "../hooks/useEnterSubmit";
import { formatTimecode } from "../detail/format";
import { cx } from "../lib/cx";
import styles from "./transcript.module.css";

/** 服务端上限（core.py 的 text 字段约束）。 */
const MAX_LENGTH = 5000;
/** 「放弃修改？」的待确认时长。比默认 4 秒长——这里要读一句话再决定。 */
const DISCARD_TIMEOUT_MS = 8000;

export interface SegmentEditorProps {
  index: number;
  start: number;
  initialText: string;
  /** 抛错交给 useAsyncAction 发 toast；成功后由调用方关闭编辑器。 */
  onSave: (text: string) => Promise<unknown>;
  onClose: () => void;
}

export function SegmentEditor({ index, start, initialText, onSave, onClose }: SegmentEditorProps) {
  const [text, setText] = useState(initialText);
  const [discardArmed, setDiscardArmed] = useState(false);
  const [touched, setTouched] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const discardRef = useRef<HTMLSpanElement | null>(null);

  const dirty = text !== initialText;
  const empty = text.trim().length === 0;
  const code = formatTimecode(start);

  const save = useAsyncAction(
    async () => {
      await onSave(text.trim());
    },
    { successMessage: undefined },
  );

  const submit = () => {
    if (empty) {
      setTouched(true);
      areaRef.current?.focus();
      return;
    }
    void save.run();
  };

  const enter = useEnterSubmit(submit, { multiline: true });

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    area.focus();
    // 全选：绝大多数编辑是「整句重写」而不是「改一个字」，选中省一次 Cmd+A。
    area.select();
  }, []);

  /**
   * Esc 之后必须把焦点交给那颗「放弃修改？」按钮，否则键盘用户按完 Esc 站在
   * 原地：按钮变了样，但焦点还在输入框里，再按 Esc 只是重复同一次表态。
   *
   * ConfirmAction 自己也会用 focusWhenExposed 抢焦点，但那条路走 rAF——
   * 页面不可见时 rAF 停摆，焦点就永远不落地。这里在提交阶段同步补一次，
   * 两条路互不冲突（focusWhenExposed 会先检查 activeElement）。
   */
  useEffect(() => {
    if (!discardArmed) return;
    discardRef.current?.querySelector("button")?.focus();
  }, [discardArmed]);

  return (
    <div ref={rootRef} className={styles.editor}>
      <div className={styles.editorHead}>
        <span className={styles.editorLabel}>
          编辑第 {index + 1} 句 · {code}
        </span>
        <span className={cx(styles.editorCount, "mono")} aria-hidden="true">
          {text.length} / {MAX_LENGTH}
        </span>
      </div>

      <textarea
        ref={areaRef}
        className={styles.editorInput}
        value={text}
        rows={3}
        maxLength={MAX_LENGTH}
        aria-label={`第 ${index + 1} 句，${code} 起`}
        aria-invalid={touched && empty ? true : undefined}
        aria-describedby={touched && empty ? `seg-error-${index}` : undefined}
        disabled={save.pending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            // 没改过就直接关；改过了先问一次，但问法是行内的，不是 confirm 弹窗。
            if (dirty) setDiscardArmed(true);
            else onClose();
            return;
          }
          enter.onKeyDown(event);
        }}
        onCompositionStart={enter.onCompositionStart}
        onCompositionEnd={enter.onCompositionEnd}
      />

      {touched && empty ? (
        <p id={`seg-error-${index}`} className={styles.editorError} role="alert">
          片段文本不能为空。删掉整句请用导出后再编辑，这里至少要留一个字。
        </p>
      ) : null}

      <div className={styles.editorActions}>
        <p className={styles.editorHint}>
          保存会让这条转录进入新版本，依赖它的 AI 笔记、章节、智能分段和译文都会失效。
        </p>
        <div className={styles.editorButtons}>
          {dirty ? (
            <span ref={discardRef} className={styles.discardSlot}>
            <ConfirmAction
              // key 让它在按下 Esc 时重新挂载成「已待确认 + 已聚焦」，
              // 于是 Esc → Enter 两键就能放弃，而不是 Esc 之后还要自己找按钮。
              key={discardArmed ? "armed" : "idle"}
              autoArm={discardArmed}
              label="取消"
              confirmLabel="放弃修改？"
              confirmVariant="danger"
              size="sm"
              timeout={DISCARD_TIMEOUT_MS}
              disabled={save.pending}
              onConfirm={onClose}
              onDisarm={() => {
                setDiscardArmed(false);
                // 只有焦点还在编辑器里才抢回来：用户可能已经 Tab 去了别处。
                if (rootRef.current?.contains(document.activeElement)) areaRef.current?.focus();
              }}
            />
            </span>
          ) : (
            <Button variant="ghost" size="sm" onClick={onClose}>
              取消
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            loading={save.pending}
            loadingLabel="保存中…"
            onClick={submit}
          >
            保存
          </Button>
        </div>
      </div>
    </div>
  );
}
