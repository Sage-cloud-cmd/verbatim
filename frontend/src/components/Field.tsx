import { useId, type ReactNode } from "react";

import { useEnterSubmit } from "../hooks/useEnterSubmit";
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
 * 第 2、3 点的实现在 hooks/useEnterSubmit.ts —— 工作台的统一输入框和任务行的
 * 重命名输入框不长成 Field 的样子，但必须共用同一套组字保护，所以抽了出去。
 */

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
  /**
   * 原生长度约束。摊到控件上而不是在 JS 里再写一份校验：登录页的提交前检查
   * 走的是 `form.reportValidity()`，它只认 DOM 上的 required / minlength /
   * maxlength。写在 JS 里的第二份规则必然与服务端和 DOM 三方漂移。
   */
  minLength?: number | undefined;
  maxLength?: number | undefined;
  /**
   * 紧贴控件右侧的附加控件（目前唯一用例：密码的显示/隐藏切换）。
   *
   * 刻意不做成「压在输入框里的绝对定位图标」：那需要给输入框留一块看不见的
   * 内边距，一旦文案或字号变了就会压字；而且叠在输入框上的按钮在 Tab 序里
   * 位置全靠 DOM 顺序，读屏里也说不清它和哪个框是一对。放在同一行里，
   * 它就是「输入框之后的下一个可聚焦控件」，命中区也不与输入区重叠。
   */
  trailing?: ReactNode | undefined;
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
    minLength,
    maxLength,
    trailing,
    onSubmit,
    className,
  } = props;

  const generatedId = useId();
  const fieldId = id ?? `field-${generatedId}`;
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;

  const submitHandlers = useEnterSubmit(onSubmit, { multiline: props.multiline === true });

  const describedBy =
    cx(error ? errorId : undefined, hint !== undefined && hint !== null ? hintId : undefined) ||
    undefined;

  const shared = {
    id: fieldId,
    value,
    disabled,
    required,
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": describedBy,
    onKeyDown: submitHandlers.onKeyDown,
    onCompositionStart: submitHandlers.onCompositionStart,
    onCompositionEnd: submitHandlers.onCompositionEnd,
    className: cx(styles.control, error && styles.invalid),
    ...(name === undefined ? {} : { name }),
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(autoComplete === undefined ? {} : { autoComplete }),
    ...(autoFocus ? { autoFocus: true } : {}),
    ...(minLength === undefined ? {} : { minLength }),
    ...(maxLength === undefined ? {} : { maxLength }),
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

      {(() => {
        const control = props.multiline ? (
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
        );
        // 没有 trailing 就不加这层包裹：其余页面的 DOM 与盒模型一行不变。
        return trailing === undefined || trailing === null ? (
          control
        ) : (
          <div className={styles.controlRow}>
            {control}
            {trailing}
          </div>
        );
      })()}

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
