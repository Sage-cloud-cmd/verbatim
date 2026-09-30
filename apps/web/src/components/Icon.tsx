import { type IconName, icons } from "./icons.gen";

export type { IconName };

/** A Material Symbols Rounded glyph. Sized by `size` (px) or the surrounding font size. */
export function Icon({
  name,
  size,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  const [viewBox, d] = icons[name];
  return (
    <svg
      className={className ? `icon ${className}` : "icon"}
      viewBox={viewBox}
      style={size ? { fontSize: size } : undefined}
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}
