/**
 * 「等这块内容真的对辅助技术可见了再聚焦」。
 *
 * 场景：从 Radix 菜单里选一项之后，行内会立刻长出一个输入框或确认按钮，
 * 我们要把焦点交给它。但菜单是 modal 的——关闭动画还在跑的那 150ms 里，
 * Radix 仍然给页面主体挂着 `aria-hidden="true"`。这段时间里抢焦点，
 * Chrome 会直接报「Blocked aria-hidden on an element because its descendant
 * retained focus」，读屏用户拿到的是一个被隐藏的焦点。真实浏览器里实测到过。
 *
 * 所以这里按帧轮询，等祖先链上不再有 aria-hidden 才 focus；
 * 超过上限就放弃并照常聚焦（宁可有一次警告，也不能让焦点永远不落地）。
 */

const MAX_WAIT_MS = 500;

function hiddenFromAssistiveTech(node: HTMLElement): boolean {
  let current: HTMLElement | null = node;
  while (current) {
    if (current.getAttribute("aria-hidden") === "true") return true;
    current = current.parentElement;
  }
  return false;
}

/** 返回一个取消函数，供 useEffect 清理。 */
export function focusWhenExposed(
  getNode: () => HTMLElement | null,
  after?: (node: HTMLElement) => void,
): () => void {
  let frame = 0;
  let cancelled = false;
  const startedAt = performance.now();

  const attempt = () => {
    if (cancelled) return;
    const expired = performance.now() - startedAt >= MAX_WAIT_MS;
    const node = getNode();
    if (!node) {
      if (!expired) frame = requestAnimationFrame(attempt);
      return;
    }
    if (hiddenFromAssistiveTech(node) && !expired) {
      frame = requestAnimationFrame(attempt);
      return;
    }
    if (document.activeElement !== node) {
      node.focus();
      after?.(node);
      // 菜单关闭时 Radix 会把焦点还给触发按钮，那一次还原可能发生在我们之后。
      // 继续盯几帧，直到焦点确实落在这里（或超时放弃，避免和用户抢焦点）。
      if (!expired) frame = requestAnimationFrame(attempt);
    }
  };

  frame = requestAnimationFrame(attempt);
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
  };
}
