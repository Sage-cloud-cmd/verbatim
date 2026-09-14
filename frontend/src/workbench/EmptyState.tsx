/**
 * 空态。
 *
 * 不写「暂无数据」：空态承担教学职责——三种提交方式各自适用于什么，
 * 以及真实的容量与平台约束。插画是静止的：粗野语言里页面本身不动，
 * 会动的只有正在被按下的控件和真实在推进的进度。
 *
 * 三张卡现在是**可点的**。它们本来就长得像三个选项、写的也是三条路，
 * 但过去点下去什么都不会发生——用户只能读完再自己回到上面那个输入框，
 * 或者去顶栏头像菜单里翻「浏览器扩展」。既然卡片说的就是「这样做」，
 * 那它就该直接把人送到那一步。
 *
 * 波形按 v3 修正过居中：7 根左右镜像对称（8/16/26/34/26/16/8），x = 36..96，
 * 含 3px 圆头描边后包围盒 34.5~97.5，中心 66；容器 rect 16~116，中心也是 66。
 * 形状对称 ⇒ 视觉重心 = 包围盒中心，两个中心同时对齐，左右间距各 18.5。
 */
import { BiliIcon, FileIcon, PuzzleIcon } from "../design/icons";
import { describeBytesLimit, describeMinutesLimit } from "./mediaDuration";
import styles from "./workbench.module.css";

export interface EmptyStateProps {
  /** 服务端的真实媒体上限，用于文案；写死在这里会跟着 .env 漂。 */
  limits: { seconds: number; bytes: number };
  /** 聚焦上面那个链接输入框。 */
  onFocusInput?: (() => void) | undefined;
  /** 打开系统文件选择器。 */
  onPickFile?: (() => void) | undefined;
  /** 打开「浏览器扩展」弹窗。 */
  onOpenExtension?: (() => void) | undefined;
}

export function EmptyState({ limits, onFocusInput, onPickFile, onOpenExtension }: EmptyStateProps) {
  return (
    <section className={styles.empty}>
      <div className={styles.emptyArt}>
        <svg width="132" height="96" viewBox="0 0 132 96" fill="none" aria-hidden="true">
          {/* 一块描边的牌子 + 一段墨色波形。粗野语言里插画也只有线与平涂，
              没有渐变、没有半透明染色，也不漂浮。 */}
          <rect
            x="16"
            y="14"
            width="100"
            height="68"
            rx="14"
            fill="var(--surface-sunken)"
            stroke="var(--line-default)"
            strokeWidth="2"
          />
          <g stroke="var(--text-primary)" strokeWidth="3" strokeLinecap="round">
            <path d="M36 44v8" />
            <path d="M46 40v16" />
            <path d="M56 35v26" />
            <path d="M66 31v34" />
            <path d="M76 35v26" />
            <path d="M86 40v16" />
            <path d="M96 44v8" />
          </g>
        </svg>
      </div>
      <h3>还没有转录任务</h3>
      <p className={styles.emptyLead}>
        粘贴一个链接，或把本地视频拖进上面的输入框，就可以开始第一次转录。
      </p>

      <div className={styles.emptyCards}>
        <EmptyCard
          icon={<BiliIcon size={17} />}
          title="粘贴 B 站链接"
          body="唯一可以直接提交的平台。复制视频地址，粘贴后按回车即可。"
          actionLabel="去粘贴链接"
          onAction={onFocusInput}
        />
        <EmptyCard
          icon={<FileIcon size={17} />}
          title="拖入本地文件"
          body={`音频或视频文件均可。单个文件不超过 ${describeBytesLimit(limits.bytes)}，时长不超过 ${describeMinutesLimit(limits.seconds)}。`}
          actionLabel="选择文件"
          onAction={onPickFile}
        />
        <EmptyCard
          icon={<PuzzleIcon size={17} />}
          title="其他平台用扩展"
          body="抖音、小鹅通、YouTube 无法从服务端抓取，需安装 Chrome 扩展后在页面上提交。"
          actionLabel="怎么装扩展"
          onAction={onOpenExtension}
        />
      </div>
    </section>
  );
}

/**
 * 一张卡。
 *
 * 给了动作就是 `<button>`，没给就退回一个静止的 `<div>`——**不是**一个点了
 * 没反应的按钮。这个组件在别处（比如以后的只读视图）复用时不该长出假控件。
 * 整张卡是命中区（触屏上一张 3 行的卡比一行小字好点得多），卡里那行
 * 「去粘贴链接」只是把「这里可以点」写出来，它自己不是第二个可聚焦元素。
 */
function EmptyCard({
  icon,
  title,
  body,
  actionLabel,
  onAction,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  actionLabel: string;
  onAction?: (() => void) | undefined;
}) {
  const content = (
    <>
      <div className={styles.emptyCardIcon}>{icon}</div>
      <h4>{title}</h4>
      <p>{body}</p>
      {onAction ? <span className={styles.emptyCardAction}>{actionLabel} →</span> : null}
    </>
  );
  if (!onAction) return <div className={styles.emptyCard}>{content}</div>;
  return (
    <button
      type="button"
      className={styles.emptyCard}
      data-press="lift"
      data-testid="empty-card"
      onClick={onAction}
    >
      {content}
    </button>
  );
}
