/**
 * 账号状态徽章。
 *
 * 四支色与任务状态徽章共用同一组 token（紫 = 待处理 / 薄荷 = 好 /
 * 珊瑚 = 停 / 灰 = 无效），于是同一个人在工作台和后台认色的经验是同一套。
 *
 * 不靠颜色区分：徽章里永远带中文文案，色盲用户、黑白打印、暗色低对比屏幕
 * 下都读得出来。填充只负责语义，边界由 2px 描边承担——描边用
 * --text-on-accent（墨，两个主题同值），因为暗色下 --line-default 是奶油，
 * 压在这四支填充上只有 1.19–2.38:1。
 */
import { cx } from "../lib/cx";
import { ACCOUNT_STATUS_LABEL, accountStatusOf } from "./adminState";
import styles from "./admin.module.css";

const BADGE_CLASS: Record<string, string | undefined> = {
  pending: styles.badgePending,
  approved: styles.badgeApproved,
  disabled: styles.badgeDisabled,
  rejected: styles.badgeRejected,
};

export function AccountBadge({ status }: { status: string }) {
  const known = accountStatusOf({ status });
  return (
    <span className={cx(styles.badge, BADGE_CLASS[status] ?? styles.badgeRejected)}>
      {known ? ACCOUNT_STATUS_LABEL[known] : status}
    </span>
  );
}
