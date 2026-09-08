/**
 * 播放快捷键：空格播放/暂停，←/→ 快退快进 5 秒。
 *
 * 全页面唯一一处全局 keydown。它的难点不是绑定，是**什么时候不该响应**。
 *
 * 老实现的黑名单是 `['INPUT','TEXTAREA','SELECT','BUTTON'].includes(tag)`
 * （static/detail.js:1999，已删除），漏了 contenteditable（审计 E5）：在思维导图里
 * 就地编辑节点时敲一个空格，视频会开始播放，而空格没有打进去。同一类漏洞在
 * T3 的行内编辑、T4 的笔记编辑、T5 的提问框上都会复现——所以这里改成
 * **白名单式的判断**：只有当焦点确实落在「不吃键的地方」时才接管按键。
 *
 * 判定顺序（任何一条命中就放行给页面）：
 *   1. 带修饰键 —— ⌘←/⌃← 是浏览器后退，Alt+→ 是前进，我们不能吞掉
 *   2. 事件已被别人 preventDefault —— 先到先得
 *   3. 焦点在可输入元素里（含 contenteditable，含它的任意祖先）
 *   4. 焦点在弹层 / 菜单 / 列表框里 —— 那里的方向键属于该控件
 *   5. 焦点在原生 <video>/<audio> 上 —— 浏览器自带的控件会自己处理空格与方向键，
 *      我们再处理一次就成了「按一下跳 10 秒」
 */
import { useEffect } from "react";

/** 焦点落在这些标签上时，按键属于那个控件。 */
const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "BUTTON", "OPTION"]);

/** 这些角色的内部有自己的键盘语义（Radix 的菜单、对话框、下拉都会命中）。 */
const OWN_KEYBOARD = '[role="menu"],[role="menubar"],[role="listbox"],[role="dialog"],[role="grid"]';

/** 可编辑区：元素自身或任一祖先声明了 contenteditable。 */
const EDITABLE = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]';

/**
 * 焦点此刻是否属于「会自己吃掉按键」的地方。
 *
 * 导出是为了单测与复用：T3/T4/T5 若要再加全局快捷键，用同一把尺子，
 * 不要各写一份黑名单。
 */
export function ownsKeyboard(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const element = target as HTMLElement;
  if (element.isContentEditable) return true;
  if (TYPING_TAGS.has(element.tagName)) return true;
  if (element.tagName === "VIDEO" || element.tagName === "AUDIO") return true;
  // closest 覆盖「焦点在 contenteditable 内部的某个子元素上」，
  // 以及「焦点在菜单项上而不是菜单容器上」这两种真实情形。
  return Boolean(element.closest(`${EDITABLE},${OWN_KEYBOARD}`));
}

export interface PlayerShortcutHandlers {
  /** 空格。返回 false 表示这一刻做不到，按键会原样交还给页面。 */
  toggle: () => boolean;
  /** ←/→。delta 为秒，可负。 */
  nudge: (deltaSeconds: number) => boolean;
  /** 关掉快捷键（没有可控播放器时）。 */
  enabled: boolean;
}

/** 与老实现相同的 5 秒步长。 */
export const NUDGE_SECONDS = 5;

export function usePlayerShortcuts({ toggle, nudge, enabled }: PlayerShortcutHandlers): void {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented) return;
      if (event.key !== " " && event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      // activeElement 比 event.target 可靠：空格的 target 在某些浏览器里是 body，
      // 而焦点其实在一个 contenteditable 里。
      if (ownsKeyboard(document.activeElement) || ownsKeyboard(event.target)) return;

      const handled =
        event.key === " "
          ? toggle()
          : nudge(event.key === "ArrowLeft" ? -NUDGE_SECONDS : NUDGE_SECONDS);
      // 只有真的处理了才 preventDefault。做不到时把空格还给页面（滚动一屏），
      // 否则用户会觉得「页面卡住了」。
      if (handled) event.preventDefault();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [toggle, nudge, enabled]);
}
