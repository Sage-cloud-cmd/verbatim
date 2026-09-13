import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

import { cx } from "../lib/cx";
import { Spinner } from "./Spinner";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  /**
   * 进行中。置位后按钮自动 disabled、显示 spinner、aria-busy="true"、cursor: wait。
   * 这是本组件存在的首要理由：老代码里防重复提交要各页面自己写，写漏了就能连点。
   */
  loading?: boolean | undefined;
  /** loading 期间替换文案（例如「保存中…」）。留空则沿用 children。 */
  loadingLabel?: ReactNode | undefined;
  /** 左侧图标。loading 时会被 spinner 顶替，避免图标与转圈同时出现。 */
  icon?: ReactNode | undefined;
  iconOnly?: boolean | undefined;
  fullWidth?: boolean | undefined;
  type?: "button" | "submit" | "reset" | undefined;
}

const SPINNER_SIZE: Record<ButtonSize, number> = { sm: 14, md: 16, lg: 18 };

/**
 * 全站唯一按钮。
 *
 * 焦点保护：原生 `disabled` 会让当前聚焦的按钮把焦点丢回 <body>，
 * 键盘用户点完一个异步按钮后 Tab 顺序就从头开始了。这里记住「变成 loading
 * 那一刻是否持有焦点」，loading 结束后把焦点还回来。
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "secondary",
    size = "md",
    loading = false,
    loadingLabel,
    icon,
    iconOnly = false,
    fullWidth = false,
    type = "button",
    disabled,
    className,
    children,
    ...rest
  },
  forwardedRef,
) {
  const innerRef = useRef<HTMLButtonElement | null>(null);
  useImperativeHandle(forwardedRef, () => innerRef.current as HTMLButtonElement, []);

  const hadFocus = useRef(false);
  useEffect(() => {
    const node = innerRef.current;
    if (!node) return;
    if (loading) {
      hadFocus.current = document.activeElement === node;
      return;
    }
    if (hadFocus.current && document.activeElement === document.body) {
      node.focus();
    }
    hadFocus.current = false;
  }, [loading]);

  const content = loading && loadingLabel !== undefined ? loadingLabel : children;

  // data-press="lift" 声明「我有按压位移」。global.css 在 prefers-reduced-motion
  // 下靠它把位移整个取消，只留颜色与投影变化——反馈还在，屏幕上不动。
  return (
    <button
      {...rest}
      ref={innerRef}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading ? "true" : undefined}
      data-variant={variant}
      data-press="lift"
      className={cx(
        styles.button,
        styles[variant],
        styles[size],
        iconOnly && styles.iconOnly,
        fullWidth && styles.fullWidth,
        className,
      )}
    >
      {loading ? (
        <span className={styles.spinnerSlot}>
          <Spinner size={SPINNER_SIZE[size]} />
        </span>
      ) : icon ? (
        <span className={styles.spinnerSlot} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {!iconOnly && content !== undefined && content !== null ? (
        <span className={styles.label}>{content}</span>
      ) : null}
    </button>
  );
});
