import { useCallback, useEffect, type MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router";

/**
 * 站内历史里每一格对应的是哪一页。React Router 把序号记在 history.state.idx 上
 * （首个条目是 0，push 加一，replace 不变），这里按序号记下路径。
 *
 * 只记在内存里：整页刷新之后之前那几格就不认识了，「返回工作台」退化成新开一次工作台，
 * 行为仍然正确，只是丢了筛选和滚动位置。
 */
const visited = new Map<number, string>();

function currentIdx(): number | null {
  const state: unknown = window.history.state;
  if (!state || typeof state !== "object" || !("idx" in state)) return null;
  const idx = (state as { idx: unknown }).idx;
  return typeof idx === "number" ? idx : null;
}

export function recordVisit(idx: number, pathname: string): void {
  visited.set(idx, pathname);
}

/** 挂在根布局上：每次地址变化都把当前这一格记下来。 */
export function useRecordVisits(): void {
  const location = useLocation();
  useEffect(() => {
    const idx = currentIdx();
    if (idx !== null) recordVisit(idx, location.pathname);
  }, [location]);
}

/**
 * 往回数到最近一次工作台，返回要后退的步数（负数）；历史里没有工作台时返回 null。
 *
 * 不能只退一步：后台切分区会压历史，退一步只会回到上一个分区。
 */
export function stepsBackToWorkbench(): number | null {
  const idx = currentIdx();
  if (idx === null) return null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (visited.get(i) === "/") return i - idx;
  }
  return null;
}

/**
 * 给「返回工作台」这类链接用的点击处理：保留真链接（中键新开、复制地址照常），
 * 普通左键点击时优先退回刚才那一屏工作台——筛选、滚动位置、列表都还在。
 */
export function useBackToWorkbench(): (event: MouseEvent<HTMLAnchorElement>) => void {
  const navigate = useNavigate();
  return useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const steps = stepsBackToWorkbench();
      if (steps !== null) void navigate(steps);
      else void navigate("/");
    },
    [navigate],
  );
}

export function taskPath(taskId: string, seconds?: number): string {
  const base = `/tasks/${encodeURIComponent(taskId)}`;
  return seconds === undefined ? base : `${base}#t=${Math.floor(seconds)}`;
}
