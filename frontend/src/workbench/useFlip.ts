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

/* 180ms（给下一帧绘制留出余量，实测稳定时间不超过 220ms）。
   列表重排是**高频**动作：每换一次筛选、每插入或删除一行都要跑一次，
   而且它跑的时候用户下一步（点行里的按钮、接着换筛选）已经准备好了。
   300ms（--dur-base，改之前的值）在这种节奏下读起来是「等它滑完」，
   180ms 才是「跟着手走」。低频的东西（弹层进出、首屏入场）可以慢，重排不行。

   这个数必须与筛选指示块 .segThumb 的 transition **严格相等**：换一次筛选时
   两段动画同时跑，长度不等就会被读成两次移动。那一边是 CSS，读不到这里的
   常量，所以两边各写一个 180 并互相点名（见 workbench.module.css 的 .segThumb）。
   不用 --dur-fast：它现在是 220ms，而且是全站共用的 token。 */
const DURATION_MS = 180;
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

    // 行的身份用 data-task-id（见 TaskRow 上那条注释）：同一条任务在前后两次
    // 渲染里必须被认成同一行，否则 FLIP 会把「换了个位置」读成「换了一行」。
    const rows = Array.from(node.querySelectorAll<HTMLElement>("[data-task-id]"));
    const next = new Map<string, number>();
    const first = positions.current;

    // 第一次渲染只记位置，不播动画（入场由 stagger 负责）。
    const shouldAnimate =
      lastSignature.current !== null && lastSignature.current !== signature && !prefersReducedMotion();

    for (const row of rows) {
      const id = row.dataset["taskId"];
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
