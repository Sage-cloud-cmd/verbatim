/**
 * 笔记编辑器。
 *
 * ── 为什么是纯 Markdown 文本框，不是富文本 ─────────────────────────────
 * 服务端存的就是一段 Markdown（`summary_md`），思维导图也靠它构树。给一个
 * 所见即所得编辑器意味着要往返转换一次结构，转丢的东西用户看不见。这里让
 * 用户直接改他将来会导出的那份文本，导出的 `.md` 与眼前所见逐字一致。
 *
 * ── 放弃修改必须是内联二次确认 ────────────────────────────────────────
 * 老实现在这种地方用 `window.confirm`（审计 C）。原生弹窗阻塞主线程、样式不可控、
 * 移动端表现不一致。这里改了字之后按 Esc / 点取消，会把「取消」原地变成
 * 「确认放弃？」——`components/ConfirmAction`，超时撤防、失焦撤防、Esc 撤防
 * 一条不减。没改过字则直接退出，不拿一次确认去烦一个没有后果的动作。
 *
 * ── 保存撞 409 时绝不静默 ────────────────────────────────────────────
 * 两把锁（字幕版本 + 笔记签名）任一对不上，服务端都会拒写并说明是哪一种。
 * 此时**编辑器保持打开、文字原样留着**，另给一条「刷新后再试」——用户的输入
 * 是他刚打的字，任何情况下都不该被一次失败的保存吃掉。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import styles from "./notes.module.css";

/** 与服务端 `update_summary` 的上限一致。超了服务端 400，不如在这里就打住。 */
export const NOTE_MAX_LENGTH = 50000;

export interface NotesEditorProps {
  initial: string;
  saving: boolean;
  /** 上一次保存撞了 409。 */
  conflict: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
  /** 「刷新后再试」：重新拉一次任务，让用户看到别处那份新版本。 */
  onRefresh: () => void;
}

export function NotesEditor({
  initial,
  saving,
  conflict,
  onSave,
  onCancel,
  onRefresh,
}: NotesEditorProps) {
  const [text, setText] = useState(initial);
  const [discarding, setDiscarding] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const dirty = text !== initial;

  // 高度跟着内容长，长到面板放不下为止（上限写在 CSS 里，超了自己滚动）。
  // 固定行数的文本框在这里最难用：笔记可能是 5 行也可能是 200 行。
  useLayoutEffect(() => {
    const node = areaRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [text]);

  useEffect(() => {
    const node = areaRef.current;
    if (!node) return;
    node.focus();
    // 光标落到末尾而不是选中全文：选中全文时误按一个键就把整篇替换掉了。
    node.setSelectionRange(node.value.length, node.value.length);
  }, []);

  const requestCancel = useCallback(() => {
    if (dirty) {
      setDiscarding(true);
      return;
    }
    onCancel();
  }, [dirty, onCancel]);

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      // ⌘/Ctrl+Enter 保存：和站内其他多行输入（提问框）同一个手势。
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        if (text.trim()) onSave(text);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        /**
         * Esc 被这个编辑器吃掉了，必须挡住它继续冒泡。
         *
         * 不挡会出一个很难看出来的 bug（真实浏览器里实测复现过）：
         * `setDiscarding(true)` 是在这次 Escape 的冒泡途中同步渲染的，
         * 新挂载的 `ConfirmAction` 会立刻把自己那条「按 Esc 撤防」的
         * document 监听器装上去；而 DOM 规范要求**在派发过程中新增、且事件
         * 还没走到的那个节点上的监听器照样被调用**——于是同一次按键先把
         * 确认按钮举起来，又当场把它按回去，用户看到的是「按 Esc 没反应」。
         */
        event.stopPropagation();
        // 有改动时不直接退出，只把「放弃修改」这颗按钮举起来，由用户再确认一次。
        // 中文输入法组字时 Esc 归输入法，浏览器不会送到这里。
        requestCancel();
      }
    },
    [onSave, requestCancel, text],
  );

  const empty = !text.trim();

  return (
    <div className={styles.editor}>
      <label className={styles.editorLabel} htmlFor="note-editor">
        编辑笔记（Markdown）
      </label>
      <textarea
        id="note-editor"
        ref={areaRef}
        className={styles.editorArea}
        value={text}
        maxLength={NOTE_MAX_LENGTH}
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        aria-describedby="note-editor-hint"
      />
      <p id="note-editor-hint" className={styles.editorHint}>
        <span className="mono">
          {text.length}/{NOTE_MAX_LENGTH}
        </span>
        <span> · ⌘/Ctrl+Enter 保存，Esc 取消。时间戳写成 [mm:ss] 就能点。</span>
      </p>

      {conflict ? (
        // 409 的具体原因已经由 toast 说过（两句不同的话，服务端分得清）。
        // 这里只留一条能动手的出路，不把同一句话再写一遍。
        <p className={styles.conflictLine} role="status">
          <button type="button" className={styles.inlineLink} onClick={onRefresh}>
            刷新后再试
          </button>
          <span>——你的文字还在上面，刷新只取回别处那份新版本。</span>
        </p>
      ) : null}

      <div className={styles.editorActions}>
        <Button
          variant="primary"
          size="sm"
          loading={saving}
          loadingLabel="保存中…"
          disabled={empty}
          onClick={() => onSave(text)}
        >
          保存
        </Button>
        {discarding ? (
          <ConfirmAction
            label="取消"
            confirmLabel="确认放弃修改？"
            size="sm"
            autoArm
            onDisarm={() => setDiscarding(false)}
            onConfirm={onCancel}
          />
        ) : (
          <Button size="sm" onClick={requestCancel}>
            取消
          </Button>
        )}
        {empty ? <span className={styles.editorWarn}>笔记不能是空的</span> : null}
      </div>
    </div>
  );
}
