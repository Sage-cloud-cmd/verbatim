/**
 * 「删除 → 5 秒内可撤销」的状态机。
 *
 * 为什么不是「确认对话框 + 立即 DELETE」：确认框把成本压在**每一次**删除上
 * （每次都要多读一句话、多点一下），却只在极少数误点时救得回来；而撤销把
 * 成本压在**出错的那一次**上——常态是一下点完就走，误删了才多花一次点击。
 * 行内二次确认（ConfirmAction）仍然留着，它挡的是「手滑点到旁边那颗按钮」，
 * 与这里挡的「删完才想起来还要用」不是同一件事。
 *
 * 状态机只有三条边，但每一条都要精确：
 *   schedule(id, payload) —— 行已经从缓存里拿掉了，这里只负责「什么时候真发」
 *   undo(id)              —— 窗口内撤销：清掉定时器，把行还回去，**不发请求**
 *   flush()              —— 页面要卸载了：把还欠着的全部立刻发出去
 *
 * 刻意做成不依赖 React、不依赖 window 的纯模块：定时器与「真正发请求」都从
 * 外面注入，于是 `node --test` 里可以用一个假时钟把三条边逐个走一遍。整套
 * 逻辑最怕的两种错（撤销后请求照样发出去 / 到期后请求没发出去）都是静默的，
 * 只有测试能钉住。
 */

/** 撤销窗口。与那条 toast 的停留时长必须相等——见 WorkbenchPage 的说明。 */
export const UNDO_WINDOW_MS = 5000;

export interface DeleteQueueHost<T> {
  /** 撤销窗口长度，默认 UNDO_WINDOW_MS。 */
  delayMs?: number | undefined;
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (handle: number) => void;
  /**
   * 真正发出删除。
   * @param keepalive true = 页面正在卸载，必须用能活过卸载的通道。
   */
  commit: (entry: T, options: { keepalive: boolean }) => void;
  /** 撤销时把行还回列表。 */
  restore: (entry: T) => void;
}

export interface DeleteQueue<T> {
  schedule: (id: string, entry: T) => void;
  /** @returns 是否真的撤销了（窗口已经过去时返回 false）。 */
  undo: (id: string) => boolean;
  /** 卸载兜底：把欠着的全部立刻发出去，返回发出的 id。 */
  flush: () => string[];
  pending: () => string[];
  /** 组件卸载时清定时器；**不发**请求（组件卸载不等于用户离开页面）。 */
  dispose: () => void;
}

export function createDeleteQueue<T>(host: DeleteQueueHost<T>): DeleteQueue<T> {
  const delayMs = host.delayMs ?? UNDO_WINDOW_MS;
  const waiting = new Map<string, { entry: T; handle: number }>();

  const fire = (id: string, keepalive: boolean): boolean => {
    const item = waiting.get(id);
    if (!item) return false;
    waiting.delete(id);
    host.clearTimer(item.handle);
    host.commit(item.entry, { keepalive });
    return true;
  };

  return {
    schedule(id, entry) {
      // 同一条被排两次（连点两次删除）：让先来的那条按原计划走完，
      // 后来的直接丢弃，否则定时器会被覆盖、第一条永远发不出去。
      if (waiting.has(id)) return;
      const handle = host.setTimer(() => fire(id, false), delayMs);
      waiting.set(id, { entry, handle });
    },
    undo(id) {
      const item = waiting.get(id);
      if (!item) return false;
      waiting.delete(id);
      host.clearTimer(item.handle);
      host.restore(item.entry);
      return true;
    },
    flush() {
      const ids = Array.from(waiting.keys());
      for (const id of ids) fire(id, true);
      return ids;
    },
    pending() {
      return Array.from(waiting.keys());
    },
    dispose() {
      for (const item of waiting.values()) host.clearTimer(item.handle);
      waiting.clear();
    },
  };
}
