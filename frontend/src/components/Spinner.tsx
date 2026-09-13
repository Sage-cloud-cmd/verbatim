import { cx } from "../lib/cx";
import styles from "./Spinner.module.css";

export interface SpinnerProps {
  /** 直径（px）。默认 16，与 body 字号同高，可直接内联在按钮里。 */
  size?: number | undefined;
  className?: string | undefined;
  /** 独立使用时的无障碍标签；嵌在按钮里由按钮的 aria-busy 负责，留空即可。 */
  label?: string | undefined;
}

/**
 * 加载指示器。
 *
 * `data-motion="essential"` 让它豁免 global.css 里的「降低动效」一刀切规则——
 * 转圈是「还在处理」的唯一线索，禁掉它等于让用户看着一个静止的图标干等。
 * 豁免后它在降低动效下改为慢速旋转。
 */
export function Spinner({ size = 16, className, label }: SpinnerProps) {
  return (
    <svg
      className={cx(styles.spinner, className)}
      data-motion="essential"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      role={label ? "status" : "presentation"}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <circle
        className={styles.track}
        cx="8"
        cy="8"
        r="6.5"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        className={styles.head}
        d="M8 1.5a6.5 6.5 0 0 1 6.5 6.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
