/**
 * 动效基元。
 *
 * 两条链路共用同一组数值：
 *   - CSS 侧（Radix 弹层用 data-state + @keyframes）读 tokens.css 里的 --dur-* / --ease-*
 *   - JS 侧（motion 驱动的进出场、列表 stagger）读本文件
 * 改动效时两边一起改，否则同一个「弹出」在不同组件里手感会不一致。
 *
 * ⚠ 具体数值待 v2 效果图对齐；这里给的是结构与合理默认值。
 * 降低动效由 <MotionConfig reducedMotion="user">（见 AppProviders）与
 * global.css 的媒体查询共同兜住，组件里不需要各自判断。
 */
import type { Transition, Variants } from "motion/react";

/** 与 tokens.css 的 --dur-* 保持一致（单位：秒，motion 用秒）。 */
export const duration = {
  instant: 0.09,
  fast: 0.16,
  base: 0.22,
  slow: 0.32,
} as const;

/** 与 tokens.css 的 --ease-* 保持一致。 */
export const ease = {
  standard: [0.2, 0.8, 0.2, 1],
  out: [0.16, 1, 0.3, 1],
  in: [0.4, 0, 1, 1],
  spring: [0.34, 1.42, 0.5, 1],
} as const;

/** 弹性物理感：用真实弹簧而不是缓动曲线，打断时不会突然跳变。 */
export const spring: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 32,
  mass: 0.9,
};

/** 更软的弹簧，用于大面积位移。 */
export const softSpring: Transition = {
  type: "spring",
  stiffness: 260,
  damping: 30,
  mass: 1,
};

/** 淡入上浮：卡片、区块首次出现。 */
export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 8 },
  visible: { opacity: 1, y: 0, transition: spring },
  exit: { opacity: 0, y: 4, transition: { duration: duration.fast, ease: ease.in } },
};

/** 列表容器：子项依次入场。配合 fadeUp 使用。 */
export const staggerList: Variants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.045, delayChildren: 0.02 } },
  exit: { transition: { staggerChildren: 0.02, staggerDirection: -1 } },
};

/** 弹层缩放进出场：Dialog / 菜单 / Toast 共用的手感。 */
export const popIn: Variants = {
  hidden: { opacity: 0, scale: 0.96, y: 6 },
  visible: { opacity: 1, scale: 1, y: 0, transition: spring },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 4,
    transition: { duration: duration.fast, ease: ease.in },
  },
};

/** 纯淡入淡出：遮罩层。 */
export const fade: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: duration.base, ease: ease.out } },
  exit: { opacity: 0, transition: { duration: duration.fast, ease: ease.in } },
};
