/**
 * The Verbatim mark, 时间环: a glass ring, a solid stretch of progress and the playhead — "taking
 * it down along the timeline". Colours come from `--logo-*` in tokens.css: a teal tile in light,
 * a dark tile with a teal ring in dark. `public/favicon.svg` and the extension's icons are the same
 * drawing (light) with a soft shadow under the progress.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `logo ${className}` : "logo"}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="logo-tile" width="100" height="100" rx="22.9" />
      <circle className="logo-ring" cx="50" cy="50" r="26" />
      <circle className="logo-edge" cx="50" cy="50" r="32.5" />
      <circle className="logo-edge" cx="50" cy="50" r="19.5" />
      <path className="logo-arc" d="M50 24A26 26 0 0 1 74.46 41.19" />
      <circle className="logo-head" cx="74.46" cy="41.19" r="9.1" />
      <circle className="logo-dot" cx="74.46" cy="41.19" r="3.4" />
    </svg>
  );
}
