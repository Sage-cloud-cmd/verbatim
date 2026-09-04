/**
 * 行首的同心套叠：底盘 + 状态环 + 平台图标 + 状态角标。
 *
 * 尺寸全部来自 v3，一个数字都不改：
 *   容器 40 · 环 r 18.25 / 描边 2.5（失败 3.2）· 平台图标 18 · 角标 13
 * 形状 = 平台，颜色 = 状态，两个维度刻意分离；再叠一层角标形状，
 * 于是黑白打印和色盲用户也能分辨（⋯ / ▸ / ✓ / !）。
 */
import type { TaskStatus } from "../api/tasks";
import type { PlatformShape } from "./platform";
import styles from "./workbench.module.css";

export interface StatusTileProps {
  status: TaskStatus;
  shape: PlatformShape;
  platformName: string;
}

export function StatusTile({ status, shape, platformName }: StatusTileProps) {
  return (
    <span className={styles.tile}>
      <svg className={styles.tileRing} viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <circle
          className={styles.ringTrack}
          cx="20"
          cy="20"
          r="18.25"
          strokeWidth="2.5"
          pathLength={100}
        />
        <circle
          className={styles.ringBar}
          cx="20"
          cy="20"
          r="18.25"
          strokeWidth="2.5"
          pathLength={100}
          transform="rotate(-90 20 20)"
        />
        <circle
          className={styles.ringDash}
          cx="20"
          cy="20"
          r="18.25"
          strokeWidth="2.5"
          pathLength={100}
        />
      </svg>
      <svg
        className={styles.tilePlat}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        role="img"
        aria-label={platformName}
      >
        <use href={`#i-${shape}`} />
      </svg>
      <span className={styles.tileFlag} aria-hidden="true">
        <svg
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.9}
          strokeLinecap="round"
          strokeLinejoin="round"
          key={status}
        >
          <use href={`#f-${status}`} />
        </svg>
      </span>
    </span>
  );
}
