// 加载更多 that presses itself when it scrolls into view. The button stays, for a browser without
// IntersectionObserver and for a page that did not come (it is pressed again by hand).
import { type RefObject, useEffect, useRef } from "react";

/** A little before it is seen, so the next cards are there by the time the end is reached. */
const AHEAD = "0px 0px 240px 0px";

/**
 * Calls `load` when the element in the returned ref is in view (or close to it) while `active`.
 * `active` is false while a page is on its way and after one failed: the observer is made again
 * once it turns true, and an element that is still in view then loads the next page too, so a
 * tall screen fills up, and a failing request is not asked for over and over.
 */
export function useLoadMoreInView<T extends HTMLElement>(
  active: boolean,
  load: () => void,
): RefObject<T | null> {
  const target = useRef<T>(null);
  const latest = useRef(load);
  latest.current = load;

  useEffect(() => {
    const element = target.current;
    if (!active || !element || typeof IntersectionObserver === "undefined") return;
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { rootMargin: AHEAD },
    );
    watch.observe(element);
    return () => watch.disconnect();
  }, [active]);

  return target;
}
