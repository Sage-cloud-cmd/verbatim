import { type ReactNode, useState } from "react";
import type { Tone } from "../lib/format";
import { toast } from "./toast";

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div
      className="progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
    >
      <div className="progress-fill" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

export function CopyButton({ text, label = "复制" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1_500);
        } catch {
          toast.error("复制失败，请手动选中复制");
        }
      }}
    >
      {copied ? "已复制" : label}
    </button>
  );
}

/** A message block for an error inside a section, with an optional retry. */
export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="note note-error" role="alert">
      <span>{message}</span>
      {onRetry ? (
        <button type="button" className="small" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}

export function Loading({ label = "加载中…" }: { label?: string }) {
  return <p className="muted">{label}</p>;
}
