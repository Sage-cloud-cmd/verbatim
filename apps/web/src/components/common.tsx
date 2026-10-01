import { type CSSProperties, Fragment, type ReactNode, useState } from "react";
import type { Tone } from "../lib/format";
import { useClamped } from "../lib/useClamped";
import { Icon, type IconName } from "./Icon";

/** A status tag: teal while running, gray when done, orange for attention, red for failure. */
export function Tag({
  tone,
  icon,
  children,
}: {
  tone: Tone;
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <span className="tag" data-tone={tone}>
      {icon ? <Icon name={icon} /> : null}
      <span>{children}</span>
    </span>
  );
}

export function ProgressBar({
  value,
  label,
  className,
}: {
  value: number;
  label: string;
  className?: string;
}) {
  return (
    <div
      className={className ? `bar ${className}` : "bar"}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
    >
      <div style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

/** A message block for an error inside a section, with an optional retry. */
export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="note note-error" role="alert">
      <Icon name="error" />
      <span className="note-text">{message}</span>
      {onRetry ? (
        <button type="button" className="btn btn-card btn-sm" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}

/** A title's trailing hashtags after its words: quieter, and a tag never breaks across lines. */
export function TitleTags({
  tags,
  render = (tag) => tag,
}: {
  tags: readonly string[];
  render?: (tag: string) => ReactNode;
}) {
  if (tags.length === 0) return null;
  return (
    <span className="title-tags">
      {tags.map((tag, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: tags are positional and may repeat
        <Fragment key={i}>
          {" "}
          <span>{render(tag)}</span>
        </Fragment>
      ))}
    </span>
  );
}

/**
 * Text that has to stay readable in full but must not push the page around: a provider's own
 * error, a failure detail. Shows `lines` lines, then a 展开全部 / 收起 switch.
 */
export function LongText({
  text,
  lines = 4,
  className,
}: {
  text: string;
  lines?: number;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const clamped = useClamped(el, open, text);
  return (
    <span className={className ? `long-text ${className}` : "long-text"}>
      <span
        ref={setEl}
        className="clamp"
        data-open={open}
        style={{ "--lines": lines } as CSSProperties}
      >
        {text}
      </span>
      {clamped || open ? (
        <button
          type="button"
          className="clamp-toggle"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "收起" : "展开全部"}
        </button>
      ) : null}
    </span>
  );
}

export function Loading({ label = "加载中…" }: { label?: string }) {
  return <p className="loading">{label}</p>;
}
