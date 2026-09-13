/**
 * 动效基元。
 *
 * 两条链路共用同一组数值：
 *   - CSS 侧（Radix 弹层用 data-state + @keyframes）读 tokens.css 里的 --dur-* / --ease-*
 *   - JS 侧（motion 驱动的进出场、列表 stagger）读本文件
 * 改动效时两边一起改，否则同一个「弹出」在不同组件里手感会不一致。
 *
 * 数值已按 v3 效果图落地。
 * 降低动效由 <MotionConfig reducedMotion="user">（见 AppProviders）与
 * global.css 的媒体查询共同兜住，组件里不需要各自判断。
 */
import type { Transition, Variants } from "motion/react";

/** 与 tokens.css 的 --dur-* 保持一致（单位：秒，motion 用秒）。数值取自 v3 效果图。 */
export const duration = {
  instant: 0.15,
  fast: 0.22,
  base: 0.3,
  slow: 0.4,
  /** 转录进度推进的节拍。CSS 侧的补间时长必须与它严格相等，否则会出现静止期。 */
  tick: 0.6,
} as const;

/** 与 tokens.css 的 --ease-* 保持一致。 */
export const ease = {
  standard: [0.62, 0, 0.38, 1],
  out: [0.22, 0.61, 0.36, 1],
  in: [0.55, 0, 0.85, 0.35],
  spring: [0.34, 1.42, 0.64, 1],
  springSoft: [0.32, 1.16, 0.52, 1],
  bounce: [0.18, 1.62, 0.42, 1],
} as const;

/** 列表入场 stagger（秒）。与 v3 的 --stagger: 45ms 对齐。 */
export const stagger = 0.045;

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
  visible: { transition: { staggerChildren: stagger, delayChildren: 0.02 } },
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
