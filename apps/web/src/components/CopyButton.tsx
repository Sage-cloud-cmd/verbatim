import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { toast } from "./toast";

/**
 * Copies `text`; for a moment the button says 已复制. `toastText` also says what to do next with
 * it (paste into the address bar…). When the clipboard is refused the text is still on the page.
 */
export function CopyButton({
  text,
  label = "复制",
  toastText,
  className,
  onCopied,
}: {
  text: string;
  label?: string;
  toastText?: string;
  className?: string;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          toast.error("复制失败，请手动选中复制");
          return;
        }
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1_600);
        if (toastText) toast.success(toastText);
        onCopied?.();
      }}
    >
      <Icon name={copied ? "check" : "content_copy"} />
      {copied ? "已复制" : label}
    </button>
  );
}
