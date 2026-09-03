import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";

import { cx } from "../lib/cx";
import styles from "./Field.module.css";

/**
 * 输入框 / 文本域封装。
 *
 * 三件老代码里各写各的事，在这里统一：
 *   1. label ↔ 控件的关联、错误信息的 aria-invalid / aria-describedby
 *   2. Enter（单行）与 Cmd/Ctrl+Enter（多行）提交
 *   3. 输入法组字保护
 *
 * 关于第 3 点：中文、日文输入法在组字期间按 Enter 是「确认候选词」，不是提交。
 * 老代码在详情页做对了（`event.isComposing || event.keyCode === 229`），
 * 但别的页面没有，于是打一半字按回车就把半句话提交出去了。
 * 这里在那个判断之外再加一道时间窗：部分输入法（Safari 上的注音、部分安卓
 * 输入法）会在 keydown 之前就派发 compositionend，此时 isComposing 已经是
 * false，只靠标志位仍会误提交。
 */

const COMPOSITION_TAIL_MS = 80;

type CommonProps = {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  /** 省略则自动生成，label 的 htmlFor 会跟着走。 */
  id?: string | undefined;
  name?: string | undefined;
  placeholder?: string | undefined;
  hint?: ReactNode | undefined;
  /** 有值即视为无效：加红边、aria-invalid、并被 aria-describedby 指向。 */
  error?: string | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  autoComplete?: string | undefined;
  autoFocus?: boolean | undefined;
  /** 单行：Enter 触发；多行：Cmd/Ctrl+Enter 触发。组字期间一律不触发。 */
  onSubmit?: (() => void) | undefined;
  className?: string | undefined;
};

export type FieldProps = CommonProps &
  (
    | {
        multiline?: false | undefined;
        type?: "text" | "email" | "password" | "url" | "search" | undefined;
        rows?: never;
      }
    | { multiline: true; type?: never; rows?: number | undefined }
  );

export function Field(props: FieldProps) {
  const {
    label,
    value,
    onChange,
    id,
    name,
    placeholder,
    hint,
    error,
    required = false,
    disabled = false,
    autoComplete,
    autoFocus = false,
    onSubmit,
    className,
  } = props;

  const generatedId = useId();
  const fieldId = id ?? `field-${generatedId}`;
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;

  const composing = useRef(false);
  const composingEndedAt = useRef(0);

  const describedBy =
    cx(error ? errorId : undefined, hint !== undefined && hint !== null ? hintId : undefined) ||
    undefined;

  const isComposing = (event: KeyboardEvent): boolean => {
    const native = event.nativeEvent as KeyboardEvent["nativeEvent"] & {
      isComposing?: boolean;
      keyCode?: number;
    };
    if (composing.current) return true;
    if (native.isComposing) return true;
    // 229 是「输入法正在处理这次按键」的历史约定，老浏览器只给这个信号。
    if (native.keyCode === 229) return true;
    return Date.now() - composingEndedAt.current < COMPOSITION_TAIL_MS;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (!onSubmit || event.key !== "Enter") return;
    if (isComposing(event)) return;
    if (props.multiline) {
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        onSubmit();
      }
      return;
    }
    event.preventDefault();
    onSubmit();
  };

  const shared = {
    id: fieldId,
    value,
    disabled,
    required,
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": describedBy,
    onKeyDown: handleKeyDown,
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
      composingEndedAt.current = Date.now();
    },
    className: cx(styles.control, error && styles.invalid),
    ...(name === undefined ? {} : { name }),
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(autoComplete === undefined ? {} : { autoComplete }),
    ...(autoFocus ? { autoFocus: true } : {}),
  };

  return (
    <div className={cx(styles.field, className)}>
      <div className={styles.labelRow}>
        <label className={styles.label} htmlFor={fieldId}>
          {label}
          {required ? (
            <span className={styles.required} aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
        {!required ? <span className={styles.optional}>选填</span> : null}
      </div>

      {props.multiline ? (
        <textarea
          {...shared}
          rows={props.rows ?? 4}
          className={cx(shared.className, styles.textarea)}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          {...shared}
          type={props.type ?? "text"}
          onChange={(event) => onChange(event.target.value)}
        />
      )}

      {error || (hint !== undefined && hint !== null) ? (
        <div className={styles.footer}>
          {error ? (
            <span className={styles.error} id={errorId} role="alert">
              <svg
                className={styles.errorIcon}
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                aria-hidden="true"
              >
                <circle cx="6" cy="6" r="5.2" stroke="currentColor" strokeWidth="1.4" />
                <path
                  d="M6 3.4v3.2"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
                <circle cx="6" cy="8.7" r="0.75" fill="currentColor" />
              </svg>
              {error}
            </span>
          ) : (
            <span />
          )}
          {hint !== undefined && hint !== null ? (
            <span className={styles.hint} id={hintId}>
              {hint}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
