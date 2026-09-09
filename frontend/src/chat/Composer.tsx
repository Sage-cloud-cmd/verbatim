/**
 * 提问输入框。
 *
 * 三件必须做对的事：
 *
 * 1. **Enter 发送、Shift+Enter 换行、输入法组字期间 Enter 不发送。**
 *    组字保护走 T1 抽出来的 `useEnterSubmit`（三重判定 + 80ms 尾窗，
 *    见 hooks/useEnterSubmit.ts）。Shift 这一层在这里加：那个 hook 只建模了
 *    「Enter 提交」和「Cmd/Ctrl+Enter 提交」两种模式，而聊天框是第三种
 *    ——Enter 提交、Shift+Enter 换行。与其为一个用法去改公共 hook 的语义，
 *    不如在唯一需要它的地方拦一次，这样别的输入框的行为一个字都不动。
 *
 * 2. **连点只发一个请求。** 发送按钮在 `pending` 时进入 loading（Button 会自动
 *    disabled + aria-busy），而真正的互斥闸在 `useAsyncAction` 的 ref 上——
 *    键盘连按 Enter 比按钮 disabled 生效更快，只有同步的 ref 拦得住。
 *
 * 3. **不能提问时说清楚为什么。** 老实现只是把 input 和按钮 disable 掉，
 *    用户看到一个灰的框，不知道是坏了还是没资格。这里永远给一句话。
 */
import { useEffect, useRef, type KeyboardEvent } from "react";

import { Button } from "../components/Button";
import { useEnterSubmit } from "../hooks/useEnterSubmit";
import { cx } from "../lib/cx";
import styles from "./chat.module.css";

/** 服务端 QuestionInput 的上限。 */
export const QUESTION_MAX = 4000;
const COUNTER_FROM = 3600;
const MAX_ROWS = 4;

export interface ComposerProps {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  pending: boolean;
  onCancel: () => void;
  active: boolean;
  /** 不能提问的原因。非空即禁用，并原样展示给用户。 */
  disabledReason: string | null;
  /** 提问后要把焦点还回来的次数标记，变化即重新聚焦。 */
  focusToken: number;
}

export function Composer({
  value,
  onChange,
  onSubmit,
  pending,
  onCancel,
  active,
  disabledReason,
  focusToken,
}: ComposerProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const disabled = disabledReason !== null;
  const enter = useEnterSubmit(() => {
    if (disabled || pending) return;
    onSubmit();
  });

  // 高度跟着内容长，封顶后转内部滚动。写死 rows 会让长问题只露最后两行。
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.style.height = "auto";
    const style = getComputedStyle(node);
    const maxHeight = parseFloat(style.lineHeight) * MAX_ROWS
      + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    node.style.height = `${Math.min(node.scrollHeight, maxHeight)}px`;
  }, [value, active]);

  // 回答落地后把焦点还给输入框：连续追问是主路径，不该每次都用鼠标点回来。
  useEffect(() => {
    if (active && focusToken > 0 && !disabled) ref.current?.focus();
  }, [focusToken, disabled, active]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Shift+Enter 是换行，交给浏览器默认行为，不进 useEnterSubmit 的提交分支。
    if (event.key === "Enter" && event.shiftKey) return;
    enter.onKeyDown(event);
  };

  const remaining = QUESTION_MAX - value.length;

  return (
    <div className={styles.composer}>
      {disabledReason ? (
        <p className={styles.composerNote} role="status">
          {disabledReason}
        </p>
      ) : null}
      <div className={cx(styles.composerBox, disabled && styles.composerBoxDisabled)}>
        <textarea
          ref={ref}
          className={styles.composerInput}
          value={value}
          rows={1}
          maxLength={QUESTION_MAX}
          disabled={disabled}
          placeholder={disabled ? "暂时不能提问" : "问点什么？Enter 发送，Shift+Enter 换行"}
          aria-label="向 AI 提问"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          onCompositionStart={enter.onCompositionStart}
          onCompositionEnd={enter.onCompositionEnd}
        />
        <div className={styles.composerFoot}>
          <span className={styles.composerHint}>
            {value.length >= COUNTER_FROM ? `还能输入 ${remaining} 字` : "Enter 发送 · Shift+Enter 换行"}
          </span>
          {pending ? <Button size="sm" onClick={onCancel}>取消等待</Button> : null}
          <Button
            size="sm"
            variant="primary"
            loading={pending}
            loadingLabel="正在回答…"
            disabled={disabled || value.trim().length === 0}
            onClick={onSubmit}
          >
            发送
          </Button>
        </div>
      </div>
    </div>
  );
}
