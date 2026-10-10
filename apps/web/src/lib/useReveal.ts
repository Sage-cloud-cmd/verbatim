import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "./useMediaQuery";

/** New text appears over about this long: the page learns of more about once a second. */
const REVEAL_MS = 1_000;
/**
 * Time between renders while revealing: about 20 a second, smooth to read without re-parsing the
 * Markdown every frame. A little under 50 ms, so that every third frame at 60 Hz qualifies.
 */
const RENDER_GAP_MS = 46;

/**
 * Text that arrives in bursts (a draft polled once a second), let out character by character:
 * what was added since the last value appears over about a second, and the first text after
 * nothing is let out from its start. A value that does not extend what is shown (the text
 * started over, or a long text's window moved on) is shown whole at once rather than typed out
 * again; so is every value with reduced motion. Null is null the moment it is passed.
 */
export function useReveal(target: string | null): string | null {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(target);
  const current = useRef(target);
  const whole = reduced || target === null || (shown !== null && !target.startsWith(shown));

  useEffect(() => {
    const from = current.current;
    if (target === null || reduced || (from !== null && !target.startsWith(from))) {
      current.current = target;
      setShown(target);
      return;
    }
    const startLength = from?.length ?? 0;
    if (startLength === target.length) return;
    const started = performance.now();
    let rendered = 0;
    let frame = requestAnimationFrame(function step(now) {
      const share = Math.min(1, (now - started) / REVEAL_MS);
      if (share < 1 && now - rendered < RENDER_GAP_MS) {
        frame = requestAnimationFrame(step);
        return;
      }
      rendered = now;
      let length = startLength + Math.round((target.length - startLength) * share);
      // Never stop between the two halves of an emoji.
      const last = target.charCodeAt(length - 1);
      if (last >= 0xd800 && last <= 0xdbff) length++;
      const next = target.slice(0, length);
      current.current = next;
      setShown(next);
      if (share < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, reduced]);

  return whole ? target : shown;
}
