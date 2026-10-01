import { useLayoutEffect, useState } from "react";

/**
 * Whether `el`, cut off by `-webkit-line-clamp` or a one-line ellipsis, is hiding text. Measured again whenever its box
 * changes size or `content` changes. While `open` (clamp lifted) the last answer is kept, so a
 * "collapse" control stays. Pass the element through a callback ref held in state, so a remount is
 * measured too.
 */
export function useClamped(el: HTMLElement | null, open: boolean, content: unknown): boolean {
  const [clamped, setClamped] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `content` only triggers a re-measure
  useLayoutEffect(() => {
    if (!el || open) return;
    const measure = () =>
      setClamped(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, open, content]);
  return clamped;
}
