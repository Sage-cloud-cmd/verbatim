import type { CSSProperties } from "react";

/**
 * An iOS-style segmented control: the white thumb springs to the chosen option. A group of
 * buttons with `aria-pressed`, so it works as a toggle group for pages that show one part at a time.
 */
export function Segmented<V extends string>({
  options,
  value,
  onChange,
  label,
  variant = "fill",
  className,
}: {
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (value: V) => void;
  label: string;
  /** fill: gray track (settings tabs) · glass: frosted, floats over content (detail) · field: inside panels. */
  variant?: "fill" | "glass" | "field";
  className?: string;
}) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  return (
    // A <fieldset> cannot be a reliable grid container (its anonymous content box does not
    // stretch), so this is a div with the group role.
    // biome-ignore lint/a11y/useSemanticElements: see above
    <div
      className={`seg seg-${variant}${className ? ` ${className}` : ""}`}
      role="group"
      aria-label={label}
      style={{ "--seg-count": options.length, "--seg-index": index } as CSSProperties}
    >
      <span className="seg-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="seg-option"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
