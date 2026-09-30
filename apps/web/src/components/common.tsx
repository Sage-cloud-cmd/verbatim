import type { ReactNode } from "react";
import type { Tone } from "../lib/format";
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

export function Loading({ label = "加载中…" }: { label?: string }) {
  return <p className="loading">{label}</p>;
}
