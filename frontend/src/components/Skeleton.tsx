import type { CSSProperties } from "react";

import { cx } from "../lib/cx";
import styles from "./Skeleton.module.css";

export interface SkeletonProps {
  shape?: "text" | "block" | "circle" | undefined;
  width?: number | string | undefined;
  height?: number | string | undefined;
  className?: string | undefined;
  style?: CSSProperties | undefined;
}

/**
 * 骨架屏占位。
 *
 * 整块骨架区域应由外层容器统一标 `aria-busy`，单个色块对读屏软件没有意义，
 * 所以这里一律 aria-hidden，避免朗读出一串无内容元素。
 */
export function Skeleton({
  shape = "text",
  width = "100%",
  height,
  className,
  style,
}: SkeletonProps) {
  const fallbackHeight = shape === "text" ? "1em" : shape === "circle" ? width : "72px";
  return (
    <span
      aria-hidden="true"
      className={cx(styles.skeleton, styles[shape], className)}
      style={{ width, height: height ?? fallbackHeight, ...style }}
    />
  );
}

export interface SkeletonTextProps {
  /** 行数。最后一行会自动缩短，避免看起来像一段实心色块。 */
  lines?: number | undefined;
  className?: string | undefined;
}

export function SkeletonText({ lines = 3, className }: SkeletonTextProps) {
  return (
    <span className={cx(styles.group, className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          shape="text"
          height="0.9em"
          width={index === lines - 1 ? "62%" : "100%"}
        />
      ))}
    </span>
  );
}
