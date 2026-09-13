/** 界面里用到的线性图标。造型取自 v3 效果图；一律 currentColor，不带颜色。 */
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 16, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const LinkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 13.5a4 4 0 005.7.3l3-3a4 4 0 00-5.7-5.7l-1.4 1.4" />
    <path d="M14 10.5a4 4 0 00-5.7-.3l-3 3a4 4 0 005.7 5.7l1.4-1.4" />
  </Icon>
);

export const UploadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 16V4" />
    <path d="M8 8l4-4 4 4" />
    <path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2" />
  </Icon>
);

export const ArrowRightIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={2}>
    <path d="M5 12h13" />
    <path d="M13 6l6 6-6 6" />
  </Icon>
);

export const SearchIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={1.8}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </Icon>
);

export const ChevronDownIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={2}>
    <path d="M6 9l6 6 6-6" />
  </Icon>
);

export const RetryIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={2}>
    <path d="M20 12a8 8 0 10-2.6 5.9" />
    <path d="M20 6v5h-5" />
  </Icon>
);

export const MoreIcon = ({ size = 18, ...rest }: IconProps) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
    <circle cx="5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="19" cy="12" r="1.6" />
  </svg>
);

export const OpenIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M14 4h6v6" />
    <path d="M20 4l-9 9" />
    <path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />
  </Icon>
);

export const RenameIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 20h16" />
    <path d="M14.5 4.5l4 4L8 19H4v-4z" />
  </Icon>
);

export const TrashIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 7h16" />
    <path d="M9 7V5h6v2" />
    <path d="M6 7l1 13h10l1-13" />
  </Icon>
);

export const SparkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 3l1.8 4.7L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
    <path d="M18 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
  </Icon>
);

export const ThemeIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="8" />
    <path d="M12 4v16a8 8 0 000-16z" fill="currentColor" stroke="none" />
  </Icon>
);

export const DatabaseIcon = (props: IconProps) => (
  <Icon {...props}>
    <ellipse cx="12" cy="6" rx="7" ry="3" />
    <path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
    <path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" />
  </Icon>
);

export const PuzzleIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 4h4v3a2 2 0 104 0V4h2v4h-3a2 2 0 100 4h3v8H4V4h6v3a2 2 0 104 0" />
  </Icon>
);

export const ShieldIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z" />
  </Icon>
);

export const MicIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0014 0" />
    <path d="M12 18v3" />
  </Icon>
);

export const CaptionIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3" y="5.4" width="18" height="13.2" rx="3.2" />
    <path d="M7.4 11.4h4.2" />
    <path d="M14.6 11.4h2" />
    <path d="M7.4 14.6h2" />
    <path d="M12.4 14.6h4.2" />
  </Icon>
);

export const LogoutIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 20H5V4h5" />
    <path d="M15 16l4-4-4-4" />
    <path d="M19 12H10" />
  </Icon>
);

export const CloseIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={2}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);

export const BiliIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={1.8}>
    <rect x="3.5" y="7.5" width="17" height="12.5" rx="3.5" />
    <path d="M8.6 3.5L11.2 7" />
    <path d="M15.4 3.5L12.8 7" />
  </Icon>
);

export const FileIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={1.8}>
    <path d="M13.6 3.4H7.4a2 2 0 00-2 2v13.2a2 2 0 002 2h9.2a2 2 0 002-2V8.4z" />
    <path d="M13.6 3.4v5h5" />
  </Icon>
);

/** 「现在提交不了」的提示图标（禁止符）。只在原因文案前出现。 */
export const BlockIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={1.8}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M6.2 6.2l11.6 11.6" />
  </Icon>
);

/** 完成通知开关用的铃铛。 */
export const BellIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={1.7}>
    <path d="M18 8.8a6 6 0 10-12 0c0 5-2 6.2-2 6.2h16s-2-1.2-2-6.2" />
    <path d="M13.7 19a2 2 0 01-3.4 0" />
  </Icon>
);

/** 通知被浏览器挡住时用的铃铛（带斜杠）。 */
export const BellOffIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={1.7}>
    <path d="M18 8.8a6 6 0 00-8.4-5.5" />
    <path d="M6.1 7.2A6 6 0 006 8.8c0 5-2 6.2-2 6.2h12" />
    <path d="M13.7 19a2 2 0 01-3.4 0" />
    <path d="M4 4l16 16" />
  </Icon>
);

/* ── 详情页新增 ────────────────────────────────────────────────────────── */

/** 返回工作台。 */
export const ArrowLeftIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={2}>
    <path d="M19 12H6" />
    <path d="M11 6l-6 6 6 6" />
  </Icon>
);

/** 导出（下载到本地）。 */
export const DownloadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 4v11" />
    <path d="M8 11l4 4 4-4" />
    <path d="M4 17v1.5A1.5 1.5 0 005.5 20h13a1.5 1.5 0 001.5-1.5V17" />
  </Icon>
);

/** 分享。 */
export const ShareIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 15V4" />
    <path d="M8.5 7.2L12 3.7l3.5 3.5" />
    <path d="M5 13v5.5A1.5 1.5 0 006.5 20h11a1.5 1.5 0 001.5-1.5V13" />
  </Icon>
);

/** 确认 / 保存。 */
export const CheckIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={2.1}>
    <path d="M4.5 12.5l4.6 4.6L19.5 6.7" />
  </Icon>
);

/** 专注模式：把左栏收起来，只看 AI 工作区。 */
export const FocusIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3.2" y="4.5" width="17.6" height="15" rx="2.4" />
    <path d="M9.6 4.5v15" />
    <path d="M6.4 10.4l-1.6 1.6 1.6 1.6" />
  </Icon>
);

/** 退出专注：把左栏放回来。 */
export const FocusExitIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3.2" y="4.5" width="17.6" height="15" rx="2.4" />
    <path d="M9.6 4.5v15" />
    <path d="M4.8 10.4l1.6 1.6-1.6 1.6" />
  </Icon>
);

/** 播放器区域。 */
export const PlayIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M10.2 9.1l5 2.9-5 2.9z" />
  </Icon>
);

/** 转录正文。 */
export const TranscriptIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5 4.8h14" />
    <path d="M5 9.6h14" />
    <path d="M5 14.4h9.5" />
    <path d="M5 19.2h6" />
  </Icon>
);

/** AI 笔记。 */
export const NoteIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6 3.6h8.2L19 8.4v12H6z" />
    <path d="M14.2 3.6v4.8H19" />
    <path d="M9 12.6h7" />
    <path d="M9 16.2h4.6" />
  </Icon>
);

/** 问 AI。 */
export const ChatIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M20 12.4c0 3.8-3.6 6.9-8 6.9a9.6 9.6 0 01-2.6-.35L4.6 20.4l1.2-3.5A6.5 6.5 0 014 12.4c0-3.8 3.6-6.9 8-6.9s8 3.1 8 6.9z" />
  </Icon>
);

/** 思维导图。 */
export const MindmapIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.8" y="9.6" width="6" height="4.8" rx="1.4" />
    <rect x="15.2" y="4" width="6" height="4.4" rx="1.4" />
    <rect x="15.2" y="15.6" width="6" height="4.4" rx="1.4" />
    <path d="M8.8 12h3.2v-5.8h3.2" />
    <path d="M12 12v5.8h3.2" />
  </Icon>
);

/** 时间戳（跳到视频这一刻）。 */
export const ClockIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={1.8}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M12 7.4V12l3.1 1.9" />
  </Icon>
);

/** 存入 Obsidian（本地知识库）。 */
export const VaultIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 3.4l7.6 4.3v8.6L12 20.6 4.4 16.3V7.7z" />
    <path d="M12 12l7.6-4.3" />
    <path d="M12 12v8.6" />
    <path d="M12 12L4.4 7.7" />
  </Icon>
);

/* ── T3b：转录内搜索 / 翻译 / 智能分段 ───────────────────────────────── */

/** 翻译。地球，与老页面的 #translate-btn 同一个意象。 */
export const GlobeIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M3.6 12h16.8" />
    <path d="M12 3.6c2.2 2.4 3.3 5.2 3.3 8.4s-1.1 6-3.3 8.4c-2.2-2.4-3.3-5.2-3.3-8.4S9.8 6 12 3.6z" />
  </Icon>
);

/** 显示译文。 */
export const EyeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.6 12S6.4 5.6 12 5.6 21.4 12 21.4 12 17.6 18.4 12 18.4 2.6 12 2.6 12z" />
    <circle cx="12" cy="12" r="2.9" />
  </Icon>
);

/** 隐藏译文。 */
export const EyeOffIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M9.9 5.9A9.6 9.6 0 0112 5.6c5.6 0 9.4 6.4 9.4 6.4a17 17 0 01-3 3.7" />
    <path d="M6.5 7.3A17 17 0 002.6 12S6.4 18.4 12 18.4a9.3 9.3 0 004.1-.94" />
    <path d="M10 10a2.9 2.9 0 004.1 4.1" />
    <path d="M4 4l16 16" />
  </Icon>
);

/** 仅显示命中段落。 */
export const FilterIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 5.4h16l-6.2 7.3v5.6l-3.6 2v-7.6z" />
  </Icon>
);

export const ChevronUpIcon = (props: IconProps) => (
  <Icon {...props} strokeWidth={2}>
    <path d="M6 15l6-6 6 6" />
  </Icon>
);

/** 停止正在跑的批处理（翻译）。 */
export const StopIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="6.6" y="6.6" width="10.8" height="10.8" rx="2.2" />
  </Icon>
);

/** 键盘。转录面板头上那颗「有哪些快捷键」的按钮用它。 */
export const KeyboardIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.6" y="6" width="18.8" height="12" rx="2.4" />
    <path d="M6.4 9.6h.01M9.6 9.6h.01M12.8 9.6h.01M16 9.6h.01M17.6 12.8h.01M6.4 12.8h.01" />
    <path d="M9.6 15.6h4.8" />
  </Icon>
);
