/**
 * 列表重排的 FLIP。
 *
 * 用途：切换筛选、插入新任务、删除一行之后，留下来的行不是「瞬移」到新位置，
 * 而是从旧位置滑过去。做法是标准的 First-Last-Invert-Play：
 * 渲染前记住每行的位置，渲染后量一次新位置，把差值当成初始 transform 播回去。
 *
 * 用 Web Animations API 而不是 CSS class 切换：动画结束会自动清掉内联样式，
 * 中途再次重排也能被新动画接管，不会像 class 方案那样残留 transform。
 * `prefers-reduced-motion` 下整段跳过。
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

const DURATION_MS = 300; // = --dur-base
const EASING = "cubic-bezier(0.32, 1.16, 0.52, 1)"; // = --ease-spring-soft

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * @param container 列表容器
 * @param signature 变化标记（筛选值 + 可见任务 id 序列）。变了才做 FLIP。
 */
export function useFlipReorder(
  container: RefObject<HTMLElement | null>,
  signature: string,
): void {
  const positions = useRef(new Map<string, number>());
  const lastSignature = useRef<string | null>(null);

  useLayoutEffect(() => {
    const node = container.current;
    if (!node) return;

    const rows = Array.from(node.querySelectorAll<HTMLElement>("[data-flip-id]"));
    const next = new Map<string, number>();
    const first = positions.current;

    // 第一次渲染只记位置，不播动画（入场由 stagger 负责）。
    const shouldAnimate =
      lastSignature.current !== null && lastSignature.current !== signature && !prefersReducedMotion();

    for (const row of rows) {
      const id = row.dataset["flipId"];
      if (!id) continue;
      const top = row.getBoundingClientRect().top;
      next.set(id, top);
      if (!shouldAnimate) continue;
      const previous = first.get(id);
      if (previous === undefined) continue;
      const delta = previous - top;
      if (Math.abs(delta) < 1) continue;
      row.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
        { duration: DURATION_MS, easing: EASING },
      );
    }

    positions.current = next;
    lastSignature.current = signature;
  }, [container, signature]);
}
