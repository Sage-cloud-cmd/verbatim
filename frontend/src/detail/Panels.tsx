/**
 * 面板骨架。
 *
 * 这里曾经还有一个 `ComingSoon` 占位组件（「即将上线」黄色药丸 + 去旧版的链接）。
 * 右栏三个 tab 现在全是真面板（AI 笔记 / 问答 / 思维导图），最后一个用它的地方
 * 随思维导图接入一起去掉了——留着一个没人引用的占位组件，等于给下一个人一句
 * 「这里可以再画一块假内容」的邀请。
 *
 * 面板头（`PanelHead`）是「内容级控制条」的唯一形态：它只承载作用于本面板内容的
 * 控件，并且贴在内容正上方。全局性的东西一律回顶栏，不在这里开第二条工具条。
 */
import type { MouseEvent, ReactNode, Ref } from "react";

import { Skeleton, SkeletonText } from "../components/Skeleton";
import { cx } from "../lib/cx";
import styles from "./detail.module.css";

export interface PanelProps {
  className?: string | undefined;
  /** 面板没有可见标题时的读屏名字。有标题的面板不必传。 */
  label?: string | undefined;
  children: ReactNode;
}

export function Panel({ className, label, children }: PanelProps) {
  return (
    <section className={cx(styles.panel, className)} aria-label={label}>
      {children}
    </section>
  );
}

export function PanelHead({
  title,
  icon,
  children,
}: {
  /**
   * 可见标题。**可以不给**：当面板头里已经有一组 tab 在指名内容是什么时，
   * 再写一遍标题只是把同一个词说两遍（「转录」面板里的「转录」tab），
   * 而这一行的宽度要留给真正的控件。此时面板的读屏名字由 `Panel label` 提供。
   */
  title?: ReactNode | undefined;
  icon?: ReactNode | undefined;
  /** 只放作用于本面板内容的控件。 */
  children?: ReactNode | undefined;
}) {
  return (
    <header className={styles.panelHead}>
      {icon ? (
        <span className={styles.panelIcon} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {title ? <h2 className={styles.panelTitle}>{title}</h2> : null}
      {title ? <div className={styles.panelHeadSpacer} /> : null}
      {children}
    </header>
  );
}

/** 面板的滚动区。两栏都用它，免得内边距与滚动条留白各写一份。 */
export function PanelBody({ busy, children, label, bodyRef }: {
  busy?: boolean;
  children: ReactNode;
  label?: string;
  bodyRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={bodyRef}
      className={styles.panelBody}
      aria-busy={busy || undefined}
      tabIndex={label ? -1 : undefined}
      role={label ? "region" : undefined}
      aria-label={label}
    >
      {children}
    </div>
  );
}

/** 面板内的分段控件（tab 组）。键盘导航由原生按钮 + Tab 提供。 */
export function PanelTabs({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: string; label: string; icon?: ReactNode }>;
  value: string;
  onChange: (next: string, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <div className={styles.tabs} role="tablist" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          className={styles.tab}
          /* 选中那一枚是黄色实填充 + 4px 硬投影，按下时压进纸里。
             data-press 让 global.css 在降低动效下把位移整个取消。 */
          data-press="lift"
          aria-selected={value === option.value}
          onClick={(event) => onChange(option.value, event)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 首屏骨架屏（修审计 B1：老实现只有 aria-busy，慢网下是三块空白面板）。 */
export function TranscriptSkeleton() {
  return (
    <div className={styles.skeletonBody} aria-hidden="true">
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className={styles.skeletonBlock}>
          <Skeleton width="64px" height="20px" />
          <SkeletonText lines={index === 3 ? 2 : 3} />
        </div>
      ))}
    </div>
  );
}

export function AsideSkeleton() {
  return (
    <div className={styles.skeletonBody} aria-hidden="true">
      <Skeleton width="52%" height="20px" />
      <SkeletonText lines={3} />
      <Skeleton width="38%" height="20px" />
      <SkeletonText lines={4} />
    </div>
  );
}
