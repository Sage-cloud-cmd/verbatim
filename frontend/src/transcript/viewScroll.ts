/** 三个转录视图各记各的阅读位置，与 DOM 重排解耦。
 * 必须在切换内容之前 save；新视图变短后浏览器夹过的 scrollTop 不能反写旧视图。
 * 每个面板独立持有一份，避免换任务时继承另一条转录的位置。
 */
export function createViewScrollMemory() {
  const positions = new Map<string, number>();
  return {
    save(view: string, scrollTop: number): void {
      positions.set(view, Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0);
    },
    restore(view: string): number {
      return positions.get(view) ?? 0;
    },
  };
}
