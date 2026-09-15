/**
 * 「选中哪句就问哪句」：在笔记正文里划一段文字，选区旁边浮出一颗追问按钮。
 *
 * 为什么不是每块一颗按钮：一份两千多字的笔记有二三十个段落、列表项和表格，
 * 每块挂一颗「追问这一点」就是二三十颗按钮常驻在阅读区里，而其中用户真正
 * 会按的最多一颗。追问的对象本来也不是「这一块」，而是他读到的那句话。
 *
 * 判定放在这个 hook 里、不在组件里，是因为它有三件容易写错的事：
 *   · 选区必须**落在笔记正文里**——页面上别处（转录、问答）的选中不该触发它；
 *   · 选区折叠（点一下、按方向键）要立刻收掉按钮，否则它会赖在屏幕上；
 *   · 坐标要相对**随内容滚动的那个容器**算，不能用视口坐标：笔记面板自己会滚，
 *     用视口坐标的话一滚按钮就和原文错位。
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** 少于两个字的选中当成误触：拖拽经过文字时浏览器常留下一两个字符的选区。 */
const MIN_SELECTION = 2;

export interface AskSelection {
  /** 选中的原文，直接作为追问的上下文。 */
  text: string;
  /** 相对容器的坐标（px），已经跟着容器滚动。 */
  top: number;
  left: number;
}

export function useAskSelection(hostRef: { current: HTMLElement | null }, enabled: boolean) {
  const [selection, setSelection] = useState<AskSelection | null>(null);
  // 读最新的 enabled/host，避免把监听器绑到旧的闭包上。
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const clear = useCallback(() => setSelection(null), []);

  useEffect(() => {
    if (!enabled) {
      setSelection(null);
      return;
    }

    const measure = () => {
      const host = hostRef.current;
      const active = window.getSelection();
      if (!host || !active || active.isCollapsed || active.rangeCount === 0) {
        setSelection(null);
        return;
      }
      const range = active.getRangeAt(0);
      // commonAncestorContainer 可能是文本节点，contains 对它同样成立。
      if (!host.contains(range.commonAncestorContainer)) {
        setSelection(null);
        return;
      }
      const text = active.toString().trim();
      if (text.length < MIN_SELECTION) {
        setSelection(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const box = host.getBoundingClientRect();
      setSelection({
        text,
        // 贴在选区上沿之上：手指与鼠标都习惯在选中内容的上方找操作。
        top: rect.top - box.top,
        left: rect.left - box.left + rect.width / 2,
      });
    };

    // 鼠标松手 / 手指离开屏幕那一刻选区才算定下来。selectionchange 太吵
    // （拖选过程中每一帧都触发），只用它来处理「选区没了」这一种情况。
    //
    // ⚠ 落在浮层自己身上的那一下要跳过：用户是在**按这颗按钮**，不是在重新划词。
    // 不跳过的话，按钮按下的瞬间选区被清掉 → 浮层卸载 → click 根本落不到它上面
    // （真实浏览器里实测：按钮看得见、点不动）。
    const insideFloat = (event: Event) => {
      const target = event.target;
      return target instanceof Element && Boolean(target.closest("[data-ask-float]"));
    };
    const onPointerUp = (event: Event) => {
      if (insideFloat(event)) return;
      window.setTimeout(measure, 0);
    };
    const onSelectionChange = () => {
      const active = window.getSelection();
      if (!active || active.isCollapsed) setSelection(null);
    };
    document.addEventListener("mouseup", onPointerUp);
    document.addEventListener("touchend", onPointerUp);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("mouseup", onPointerUp);
      document.removeEventListener("touchend", onPointerUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [enabled, hostRef]);

  return { selection, clear };
}
