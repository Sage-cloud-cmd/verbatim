/**
 * 行首的平台方块：44×44、2px 墨线、圆角 10，里面是 22px 的平台图形。
 *
 * 形状 = 平台。**状态不在这里出现**：它由后面那枚平涂徽章（颜色 + 图形 +
 * 文字，三重冗余）和转录中的进度条承担。
 *
 * 上一版这里叠了「底盘 + 状态环 + 平台图标 + 状态角标」四层同心圆：
 * 同一行里状态被讲了两遍，那圈进度环和下面的进度条还是同一份数据；
 * 而在配给制的色彩规则下，环 + 角标会把整屏最稀缺的饱和色配额吃掉。
 */
import type { PlatformShape } from "./platform";
import styles from "./workbench.module.css";

export interface StatusTileProps {
  shape: PlatformShape;
  platformName: string;
}

export function StatusTile({ shape, platformName }: StatusTileProps) {
  return (
    <span className={styles.tile}>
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
    </span>
  );
}
