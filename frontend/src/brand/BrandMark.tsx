/**
 * 品牌符号「转 / Turn」（图标方案 C）。
 *
 * 造型：一笔从竖直柔和地转成水平（转角是半径 3.8 的圆弧，不是硬折角），
 * 下方一条短横线把它落回「文字」的语境。媒体沿竖直的时间往下走，
 * 文字沿水平的行往右读 —— 转录就是那个 90 度的弯。
 *
 * 两套画法，切换阈值 26px（来自图标方案页的规格）：
 *   display（viewBox 24）≥ 26px：笔画 2.5，转角弧半径 3.8
 *   micro（viewBox 16）  ≤ 20px：笔画 2，转角弧半径 2.6，为小尺寸重新排布
 * 顶栏的品牌牌面是 28×28 的琥珀色圆角方块（v3 效果图冻结的构图），
 * 牌面里的符号是单色的，所以这里默认走 currentColor。
 */

export interface BrandMarkProps {
  size?: number | undefined;
  /** 单色（跟随 currentColor）还是双色（琥珀 + 墨）。牌面里必须用单色。 */
  tone?: "mono" | "duo" | undefined;
  className?: string | undefined;
  title?: string | undefined;
}

const AMBER = "#c0793c";
const INK = "#221f1b";

export function BrandMark({ size = 28, tone = "mono", className, title }: BrandMarkProps) {
  const micro = size <= 20;
  const stroke = micro ? 2 : 2.5;
  const accent = tone === "duo" ? AMBER : "currentColor";
  const ink = tone === "duo" ? INK : "currentColor";
  const labelled = title !== undefined;

  if (micro) {
    return (
      <svg
        className={className}
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        role={labelled ? "img" : "presentation"}
        aria-hidden={labelled ? undefined : true}
      >
        {labelled ? <title>{title}</title> : null}
        <path
          d="M3.76 8.24A2.6 2.6 0 0 0 5.6 9H13.6"
          stroke={ink}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
        <path
          d="M3 2.6V6.4A2.6 2.6 0 0 0 3.76 8.24"
          stroke={accent}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
        <path d="M5.6 13H11" stroke={ink} strokeWidth={stroke} strokeLinecap="round" />
      </svg>
    );
  }

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role={labelled ? "img" : "presentation"}
      aria-hidden={labelled ? undefined : true}
    >
      {labelled ? <title>{title}</title> : null}
      {tone === "duo" ? (
        <defs>
          {/* 换色点压在弧的中点而不是直线段上：看不出接缝，只看得出「暖过去、冷下来」。 */}
          <linearGradient
            id="brand-turn-gradient"
            gradientUnits="userSpaceOnUse"
            x1="5"
            y1="4.4"
            x2="16.5"
            y2="15.6"
          >
            <stop offset="0" stopColor={AMBER} />
            <stop offset="0.34" stopColor={AMBER} />
            <stop offset="0.66" stopColor={INK} />
            <stop offset="1" stopColor={INK} />
          </linearGradient>
        </defs>
      ) : null}
      <path
        d="M5 4.4V10.4A3.8 3.8 0 0 0 8.8 14.2H19.8"
        stroke={tone === "duo" ? "url(#brand-turn-gradient)" : "currentColor"}
        strokeWidth={stroke}
        strokeLinecap="round"
      />
      <path d="M8.8 19.8H15.6" stroke={ink} strokeWidth={stroke} strokeLinecap="round" />
    </svg>
  );
}
