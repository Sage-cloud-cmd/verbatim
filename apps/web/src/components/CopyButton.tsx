import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { toast } from "./toast";

/**
 * Puts `text` on the clipboard: through the Clipboard API where the page may use it, else by the
 * older select-and-copy, which still works on plain-http pages and in most in-app browsers. The
 * text is selected for a moment right after `near`: while a sheet is open, nothing outside it can
 * hold a selection. False when the browser would not take it either way.
 */
async function copyText(text: string, near: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No Clipboard API here, or it refused: try the older way.
  }
  const field = document.createElement("textarea");
  field.value = text;
  // Read-only keeps a phone's keyboard down; out of sight, but not `display: none`, which
  // cannot be selected.
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  near.after(field);
  field.select();
  field.setSelectionRange(0, text.length);
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    near.focus();
  }
}

/**
 * Copies `text`; for a moment the button says 已复制. `toastText` also says what to do next with
 * it (paste into the address bar…). When the browser will not copy, the button itself says so:
 * that is where the person is looking, and a toast would sit behind an open sheet. The text is
 * still on the page to select by hand. `icon={false}` is for a text-only pill.
 */
export function CopyButton({
  text,
  label = "复制",
  toastText,
  className,
  icon = true,
  onCopied,
}: {
  text: string;
  label?: string;
  toastText?: string;
  className?: string;
  icon?: boolean;
  onCopied?: () => void;
}) {
  const [outcome, setOutcome] = useState<"copied" | "failed" | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={className}
      onClick={async (event) => {
        const copied = await copyText(text, event.currentTarget);
        setOutcome(copied ? "copied" : "failed");
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setOutcome(null), copied ? 1_600 : 6_000);
        if (!copied) return;
        if (toastText) toast.success(toastText);
        onCopied?.();
      }}
    >
      {icon ? (
        <Icon
          name={outcome === "copied" ? "check" : outcome === "failed" ? "error" : "content_copy"}
        />
      ) : null}
      {outcome === "copied" ? "已复制" : outcome === "failed" ? "复制失败，请手动选中复制" : label}
    </button>
  );
}
