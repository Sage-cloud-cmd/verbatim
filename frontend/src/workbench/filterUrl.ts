/**
 * 状态筛选 ↔ 地址栏 `?status=`。
 *
 * 筛选原来只活在组件 state 里：刷新、从详情页按浏览器后退、或者把地址发给
 * 别人，回来永远是「全部」。用户刚刚做的那一次筛选被无声地丢掉，而屏幕上
 * 又没有任何东西说明它被丢掉了。
 *
 * 写回用 `replaceState` 而不是 `pushState`：筛选不是一次导航，压进历史栈
 * 之后按后退会在四个筛选值之间来回跳，真正想回去的那一页反而要按四下。
 *
 * 这里只做映射，不碰 `window`，于是可以被 `node --test` 直接跑。
 */
import type { TaskFilter } from "./TaskList";

/** 默认值不写进地址：`/?status=all` 与 `/` 是同一个页面，不该有两个地址。 */
export const DEFAULT_FILTER: TaskFilter = "all";

const FILTERS: readonly TaskFilter[] = ["all", "running", "done", "failed"];

export function isTaskFilter(value: string | null | undefined): value is TaskFilter {
  return typeof value === "string" && (FILTERS as readonly string[]).includes(value);
}

/**
 * 从 `location.search` 读筛选值。
 * 认不出来（手敲错、旧链接、被别的参数占了）就回默认值，绝不抛错——
 * 一个坏参数不该让整页白屏。
 */
export function parseFilter(search: string): TaskFilter {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  } catch {
    return DEFAULT_FILTER;
  }
  const value = params.get("status");
  return isTaskFilter(value) ? value : DEFAULT_FILTER;
}

/**
 * 把筛选值写回查询串，保留其它参数（`?next=`、将来的搜索词都可能在）。
 * @returns 新的查询串，含前导 `?`；没有任何参数时返回空字符串。
 */
export function filterSearch(search: string, filter: TaskFilter): string {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  } catch {
    params = new URLSearchParams();
  }
  if (filter === DEFAULT_FILTER) params.delete("status");
  else params.set("status", filter);
  const next = params.toString();
  return next ? `?${next}` : "";
}
