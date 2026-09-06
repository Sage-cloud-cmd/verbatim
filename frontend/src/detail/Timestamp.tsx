/**
 * 时间戳 —— 详情页**唯一**的「跳到某一刻」外观。
 *
 * 老实现同一个动作有四套长相：`.timestamp` 是带边框的胶囊、`.sent` 是无边框
 * 的行内文字、`.ts-link` 是另一种边框、`.mm-time` 是无边框等宽字体。
 * 于是「哪些字是可以点的」这件事，用户要在四个地方分别学一次。
 *
 * 这里只有一种长相。7 个入口（段落时间戳 / 句子 / 字幕行 / 章节卡 /
 * 笔记内 `[mm:ss]` / 导图卡片 / 导图详情浮层）全部用这个组件，
 * `density` 只改内边距，**不改颜色、边框、圆角和字号**——密度是排版需要，
 * 可点性不能因为放在哪里就变样。
 *
 * 硬性约束（不要放宽）：
 *   · 命中区 ≥24×24，粗指针（触屏）下 ≥44×44。老实现里 `.mm-fold` 21px、
 *     `.segment-tools` 约 19px，手指点不中。
 *   · 不依赖 hover 显形。老实现的「复制本段」在触屏上永久不可见。
 *   · 字号只从 tokens 字阶取（--fs-meta = 12px 是全站次要信息的下限）。
 *     老实现在 8–12.5px 之间挤了 9 个字号，其中 8/9px 低于可读下限。
 */
import { forwardRef, type ReactNode } from "react";

import { cx } from "../lib/cx";
import { formatTimecode } from "./format";
import { usePlayback } from "./playback";
import styles from "./detail.module.css";

export interface TimestampProps {
  seconds: number;
  /** 对应的转录片段下标。传了就能在跳转瞬间同步高亮，不必等播放器回报。 */
  index?: number | undefined;
  /**
   * compact：嵌在正文行内（笔记里的 `[mm:ss]`、字幕行前缀）。
   * regular：独立成块（章节卡、段落起始时间）。
   */
  density?: "compact" | "regular" | undefined;
  /** 时间码之后的补充文字，例如章节标题。 */
  children?: ReactNode | undefined;
  className?: string | undefined;
  /** 当前正在播放这一段。只加一层选中底色，不改结构。 */
  active?: boolean | undefined;
  /**
   * roving tabindex 用。
   *
   * 转录正文里有上千个可聚焦元素，若每一个都是 Tab 停靠点，键盘用户要按上千次
   * 才能走出正文。T3 的做法是「同一时刻只有光标所在的那一段可 Tab」，
   * 段落时间戳作为该段的第一个停靠点，需要能被外部改成 -1。
   */
  tabIndex?: number | undefined;
}

export const Timestamp = forwardRef<HTMLButtonElement, TimestampProps>(function Timestamp(
  { seconds, index, density = "regular", children, className, active = false, tabIndex },
  ref,
) {
  const { seek, canSeek } = usePlayback();
  const code = formatTimecode(seconds);
  return (
    <button
      ref={ref}
      type="button"
      className={cx(styles.timestamp, density === "compact" && styles.timestampCompact, className)}
      data-active={active ? "true" : undefined}
      data-press="lift"
      {...(tabIndex === undefined ? {} : { tabIndex })}
      // 播放器没就绪时依然可点——会退回原站定位。所以这里说的是「去哪」而不是「能不能」。
      aria-label={canSeek ? `跳到 ${code}` : `在原站打开并定位到 ${code}`}
      onClick={() => seek(seconds, index)}
    >
      <span className={cx(styles.timestampCode, "mono")}>{code}</span>
      {children ? <span className={styles.timestampText}>{children}</span> : null}
    </button>
  );
});
