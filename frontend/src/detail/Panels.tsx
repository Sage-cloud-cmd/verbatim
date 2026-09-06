/**
 * 面板骨架与「尚未上线」占位。
 *
 * T1 只搭版面，播放器（T2）、转录正文与搜索（T3）、AI 笔记（T4）、AI 问答（T5）
 * 都还没实现。这里的原则和新工作台一致：**入口保留、位置留准、但不假装已经做完**。
 * 每一块占位都说清三件事——它是什么、什么时候来、现在想用去哪。
 *
 * 面板头（`PanelHead`）是「内容级控制条」的唯一形态：它只承载作用于本面板内容的
 * 控件，并且贴在内容正上方。全局性的东西一律回顶栏，不在这里开第二条工具条。
 */
import type { ReactNode } from "react";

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
export function PanelBody({ busy, children }: { busy?: boolean; children: ReactNode }) {
  return (
    <div className={styles.panelBody} aria-busy={busy || undefined}>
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
  onChange: (next: string) => void;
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
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export interface ComingSoonProps {
  title: string;
  /** 这一块具体会带来什么。写清楚，别写「敬请期待」。 */
  detail: string;
  /** 现在就想用的话去哪。传 null 表示旧版也没有。 */
  legacyHref?: string | null | undefined;
  /** 骨架预览的行数，用来把版面比例先占准。 */
  lines?: number;
}

export function ComingSoon({ title, detail, legacyHref, lines = 4 }: ComingSoonProps) {
  return (
    <div className={styles.comingSoon}>
      <div className={styles.comingSoonHead}>
        <span className={styles.comingSoonTag}>即将上线</span>
        <p className={styles.comingSoonTitle}>{title}</p>
      </div>
      {/* 目标稿里笔记标题与正文之间是一道短墨杠，不是分隔线——
          它属于排版而不是分区，所以画在标题这一侧。 */}
      <div className={styles.comingSoonRule} aria-hidden="true" />
      <p className={styles.comingSoonDetail}>{detail}</p>
      {legacyHref ? (
        <a className={styles.comingSoonLink} href={legacyHref} data-press="lift">
          先到旧版详情页使用
        </a>
      ) : null}
      {/* 骨架不是装饰：它把这块内容将来的密度先占出来，
          免得 T3/T4 接进来时整页比例重新洗一次牌。 */}
      <div className={styles.comingSoonPreview} aria-hidden="true">
        <SkeletonText lines={lines} />
      </div>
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
