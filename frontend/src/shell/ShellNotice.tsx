/**
 * /next/login 与 /next/admin 的外壳。
 *
 * 这两条路由在 /next 里**还没有实现**，能用的是同名老页面。原来它们渲染的是
 * 构建探针（裸标题 + 计数器按钮），既不属于这套视觉语言，也没告诉用户去哪。
 *
 * 这里只做一件事：把那块面换成本语言里的一张卡，说清「它是什么 / 现在是什么
 * 状态 / 现在想用去哪」。不新增任何功能——入口保留，但不假装已经做完。
 */
import { BrandMark } from "../brand/BrandMark";
import styles from "./shell.module.css";

export interface ShellNoticeProps {
  /** 页面主标题，例如「登录」。 */
  title: string;
  /** 现在是什么状态、为什么先去老页面。写清楚，别写「敬请期待」。 */
  detail: string;
  /** 现在就要用的话去哪。 */
  actionHref: string;
  actionLabel: string;
}

export function ShellNotice({ title, detail, actionHref, actionLabel }: ShellNoticeProps) {
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brand}>
          <span className={styles.brandMark} aria-hidden="true">
            <BrandMark size={20} />
          </span>
          <span className={styles.brandName}>VideoTranscriber</span>
        </div>

        <h1 className={styles.title}>{title}</h1>
        <div className={styles.rule} aria-hidden="true" />
        <p className={styles.detail}>{detail}</p>

        {/* 按下位移由 CSS 给；data-press 让 global.css 在降低动效下取消位移。 */}
        <a className={styles.action} href={actionHref} data-press="lift">
          {actionLabel}
        </a>
      </div>
    </main>
  );
}
