import { useRef, type KeyboardEvent } from "react";

/**
 * 「回车提交」+ 输入法组字保护。
 *
 * 从 Field 里抽出来，因为不是每个输入框都长成 Field 那样（工作台的统一输入框
 * 是「图标 + 输入 + 选择文件」的组合体，任务行的重命名是一个贴在标题位置的
 * 裸 input）。行为必须只有一份实现，否则「打一半中文按回车把半句话提交出去」
 * 这个缺陷会在没走 Field 的地方复活。
 *
 * 中文 / 日文输入法在组字期间按 Enter 是「确认候选词」，不是提交。判定要三重：
 *   1. compositionstart/end 自己维护的标志位
 *   2. 原生事件的 isComposing
 *   3. keyCode === 229（老浏览器唯一给出的信号）
 * 再加一道时间窗：部分输入法（Safari 注音、部分安卓输入法）会在 keydown
 * 之前就派发 compositionend，此时 isComposing 已经是 false，只靠标志位仍会误提交。
 */

const COMPOSITION_TAIL_MS = 80;

export interface EnterSubmitOptions {
  /** 多行：只有 Cmd/Ctrl+Enter 才提交，裸 Enter 是换行。 */
  multiline?: boolean | undefined;
}

export interface EnterSubmitHandlers {
  onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
}

export function useEnterSubmit(
  onSubmit: (() => void) | undefined,
  options: EnterSubmitOptions = {},
): EnterSubmitHandlers {
  const composing = useRef(false);
  const composingEndedAt = useRef(0);

  const isComposing = (event: KeyboardEvent): boolean => {
    const native = event.nativeEvent as KeyboardEvent["nativeEvent"] & {
      isComposing?: boolean;
      keyCode?: number;
    };
    if (composing.current) return true;
    if (native.isComposing) return true;
    if (native.keyCode === 229) return true;
    return Date.now() - composingEndedAt.current < COMPOSITION_TAIL_MS;
  };

  return {
    onKeyDown: (event) => {
      if (!onSubmit || event.key !== "Enter") return;
      if (isComposing(event)) return;
      if (options.multiline) {
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          onSubmit();
        }
        return;
      }
      event.preventDefault();
      onSubmit();
    },
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
      composingEndedAt.current = Date.now();
    },
  };
}
