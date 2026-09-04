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
