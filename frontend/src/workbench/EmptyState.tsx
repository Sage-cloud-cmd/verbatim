/**
 * 空态。
 *
 * 不写「暂无数据」：空态承担教学职责——三种提交方式各自适用于什么，
 * 以及真实的容量与平台约束。插画里的声波是这一屏唯一的动效。
 *
 * 波形按 v3 修正过居中：7 根左右镜像对称（8/16/26/34/26/16/8），x = 36..96，
 * 含 3px 圆头描边后包围盒 34.5~97.5，中心 66；容器 rect 16~116，中心也是 66。
 * 形状对称 ⇒ 视觉重心 = 包围盒中心，两个中心同时对齐，左右间距各 18.5。
 */
import { BiliIcon, FileIcon, PuzzleIcon } from "../design/icons";
import styles from "./workbench.module.css";

export function EmptyState() {
  return (
    <section className={styles.empty}>
      <div className={styles.emptyArt}>
        <svg width="132" height="96" viewBox="0 0 132 96" fill="none" aria-hidden="true">
          <rect
            x="16"
            y="14"
            width="100"
            height="68"
            rx="16"
            fill="var(--surface-raised)"
            stroke="var(--line-subtle)"
          />
          <rect x="16" y="14" width="100" height="68" rx="16" fill="var(--brand-soft)" opacity="0.5" />
          <g
            className={styles.emptyWave}
            stroke="var(--brand-primary)"
            strokeWidth="3"
            strokeLinecap="round"
            opacity="0.55"
          >
            <path d="M36 44v8" />
            <path d="M46 40v16" />
            <path d="M56 35v26" />
            <path d="M66 31v34" />
            <path d="M76 35v26" />
            <path d="M86 40v16" />
            <path d="M96 44v8" />
          </g>
          <rect
            x="16"
            y="14"
            width="100"
            height="68"
            rx="16"
            fill="none"
            stroke="var(--line-subtle)"
          />
        </svg>
      </div>
      <h3>还没有转录任务</h3>
      <p className={styles.emptyLead}>
        粘贴一个链接，或把本地视频拖进上面的输入框，就可以开始第一次转录。
      </p>

      <div className={styles.emptyCards}>
        <div className={styles.emptyCard}>
          <div className={styles.emptyCardIcon}>
            <BiliIcon size={17} />
          </div>
          <h4>粘贴 B 站链接</h4>
          <p>唯一可以直接提交的平台。复制视频地址，粘贴后按回车即可。</p>
        </div>
        <div className={styles.emptyCard}>
          <div className={styles.emptyCardIcon}>
            <FileIcon size={17} />
          </div>
          <h4>拖入本地文件</h4>
          <p>音频或视频文件均可。单个文件不超过 4 GiB，时长不超过 60 分钟。</p>
        </div>
        <div className={styles.emptyCard}>
          <div className={styles.emptyCardIcon}>
            <PuzzleIcon size={17} />
          </div>
          <h4>其他平台用扩展</h4>
          <p>抖音、小鹅通、YouTube 无法从服务端抓取，需安装 Chrome 扩展后在页面上提交。</p>
        </div>
      </div>
    </section>
  );
}
