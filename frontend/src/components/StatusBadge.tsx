import { cx } from "../lib/cx";
import styles from "./StatusBadge.module.css";

/** 与后端任务状态枚举一一对应，不要在这之外新增值。 */
export type TaskStatus = "pending" | "processing" | "success" | "failed";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  pending: "排队中",
  processing: "处理中",
  success: "已完成",
  failed: "失败",
};

export interface StatusBadgeProps {
  status: TaskStatus;
  /** 覆盖默认文案，例如「排队中 · 第 3 位」。 */
  label?: string | undefined;
  size?: "sm" | "md" | undefined;
  className?: string | undefined;
}

/**
 * 任务状态徽章。
 *
 * 不靠颜色区分：四个状态各有一个轮廓完全不同的图标——
 * 空心圆+指针（排队）、缺口圆弧（处理中，会转）、对勾（完成）、三角警示（失败）。
 * 色盲用户、黑白打印、暗色低对比屏幕下都能分辨。
 */
export function StatusBadge({ status, label, size = "sm", className }: StatusBadgeProps) {
  return (
    <span
      className={cx(styles.badge, styles[status], size === "md" && styles.md, className)}
      data-status={status}
    >
      <StatusIcon status={status} />
      {label ?? STATUS_LABEL[status]}
    </span>
  );
}

function StatusIcon({ status }: { status: TaskStatus }) {
  const size = 13;
  const common = {
    className: styles.icon,
    width: size,
    height: size,
    viewBox: "0 0 14 14",
    fill: "none",
    "aria-hidden": true as const,
  };

  if (status === "pending") {
    // 空心圆 + 时钟指针：轮廓是「圆」。
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="5.3" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M7 4.2V7l1.9 1.4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (status === "processing") {
    // 缺口圆弧：轮廓是「不闭合的圆」，并且在转。
    return (
      <svg {...common} data-motion="essential">
        <g className={styles.spin}>
          <path
            d="M7 1.7a5.3 5.3 0 1 1-4.6 2.65"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </g>
      </svg>
    );
  }

  if (status === "success") {
    // 对勾：轮廓是「折线」。
    return (
      <svg {...common}>
        <path
          d="M2.4 7.4l3 3L11.6 4"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // 三角警示：轮廓是「三角」，与前三个都不撞。
  return (
    <svg {...common}>
      <path
        d="M7 1.9l5.4 9.4H1.6L7 1.9z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M7 5.6v2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="7" cy="9.8" r="0.75" fill="currentColor" />
    </svg>
  );
}
