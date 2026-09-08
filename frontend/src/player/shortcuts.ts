/**
 * 播放快捷键：空格播放/暂停，←/→ 快退快进 5 秒，`[` / `]` 调倍速。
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
 *   4. 焦点在弹层 / 菜单 / 列表框 / tab 组里 —— 那里的方向键属于该控件
 *   5. 空格落在**键盘聚焦**的按钮上 —— 那是 <button> 的原生激活语义
 *
 * ── BUTTON 为什么从黑名单里去掉（审计 G2）────────────────────────────
 *
 * 老的黑名单把 BUTTON 整个排除，于是**点过页面上任何一颗按钮之后，空格与
 * ←/→ 就全失效了**——实测：点一下「逐句」tab，此后空格按下去视频纹丝不动。
 * 而阅读转录时用户几乎一定会先点点什么（切 tab、开搜索、翻译），所以这条
 * 命中率极高：用户的结论是「这一页的快捷键是坏的」。
 *
 * 但整颗 BUTTON 也不能简单放行：`<button>` 的原生语义就是**空格激活**，
 * 键盘用户 Tab 到「导出」上按空格必须导出，不能变成播放视频。
 *
 * 判据因此不是「是不是按钮」，而是「这个焦点是**怎么来的**」：
 *   · `:focus-visible` 命中（键盘 Tab 过来的）→ 空格归按钮，原生语义不动
 *   · 没命中（鼠标/触摸点出来的残留焦点）→ 空格归播放器
 * 这正是 `:focus-visible` 这个伪类被发明出来要区分的那件事，浏览器自己
 * 维护那套启发式，我们不必再猜一遍。
 *
 * ←/→ 一律归播放器：`<button>` 没有方向键语义；真正有方向键语义的容器
 * （菜单、列表框、tab 组、对话框）在第 4 条就已经放行了。
 *
 * ── <video> 为什么也从黑名单里去掉（审计 J）──────────────────────────
 *
 * 原生 `<video controls>` 自己的方向键步长由浏览器定：实测 Chrome 下按一次
 * → 走 7.2 秒，而这一页的菜单、说明、这份文件都写着 5 秒。同一个按键在同
 * 一个页面上有两种步长，取决于焦点此刻在哪——用户不可能知道这条规则。
 * 现在我们自己接管，两条路都走 NUDGE_SECONDS；`<video tabIndex={-1}>`
 * 顺带把它从 Tab 序列里拿掉（见 MediaSurface），点击造成的焦点仍然存在，
 * 但按键行为已经统一了。
 *
 * ⚠ 但只把 VIDEO 从名单里去掉**还不够**，这一条是真实浏览器验证补出来的：
 * Chrome 原生控件条处理方向键的时机**早于事件冒泡到 document**。实测轨迹
 * （ux-audit/fix-d/d-diag.log）：
 *     document 捕获   ct=200.0  defaultPrevented=false
 *     video   冒泡    ct=207.2  ← 原生已经跳完了
 *     document 冒泡   ct=212.2  ← 我们再 +5，一次按键走了 12.2 秒
 * 冒泡阶段的 preventDefault 来得太晚。所以多加一个**只认媒体元素**的捕获
 * 监听（见 usePlayerShortcuts 里的 blockNativeMediaKeys）：焦点在
 * `<video>` / `<audio>` 上时提前 preventDefault，把原生那一跳摁掉，真正
 * 的动作仍然由下面那个冒泡监听统一执行。
 *
 * 为什么不干脆把主监听整个改成捕获：捕获会跑在页面上所有组件之前，
 * 「事件已被别人 preventDefault 就放行」这条先到先得的判据会失效——
 * 思维导图节点上的 ←/→（MindmapCard）正是靠它保住的。范围收窄到媒体
 * 元素，既解决了这一处，又不动全局的按键优先级。
 */
import { useEffect } from "react";

/**
 * 焦点落在这些标签上时，按键属于那个控件。
 *
 * ⚠ **不含 BUTTON**（理由见文件抬头：审计 G2）。空格在按钮上的原生语义由
 * `keyboardFocusedButton` 单独守，那条判据看的是焦点怎么来的，不是标签是什么。
 * ⚠ **不含 VIDEO / AUDIO**：它们的方向键步长由浏览器定（实测 7.2s），
 * 与这一页承诺的 5 秒不一致。
 */
const TYPING_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT", "OPTION"]);

/**
 * 这些角色的内部有自己的键盘语义（Radix 的菜单、对话框、下拉都会命中）。
 * tablist / tab 也在内：一排 tab 的 ←/→ 属于那一排，不属于播放器。
 */
const OWN_KEYBOARD =
  '[role="menu"],[role="menubar"],[role="listbox"],[role="dialog"],[role="grid"],' +
  '[role="tablist"],[role="tab"],[role="radiogroup"],[role="slider"],[role="separator"]';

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
  // closest 覆盖「焦点在 contenteditable 内部的某个子元素上」，
  // 以及「焦点在菜单项上而不是菜单容器上」这两种真实情形。
  return Boolean(element.closest(`${EDITABLE},${OWN_KEYBOARD}`));
}

/**
 * 空格此刻是不是属于一颗**键盘聚焦**的按钮。
 *
 * 只有这一种情况要把空格还回去：Tab 走到「导出」上按空格必须导出。
 * 鼠标点完留下的焦点不算——那正是审计 G2 里「点过 tab 之后空格就死了」的形状。
 */
export function keyboardFocusedButton(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const button = target.closest('button,[role="button"],a[href],summary');
  if (!button) return false;
  try {
    return button.matches(":focus-visible");
  } catch {
    // 老浏览器没有 :focus-visible。此时按「有焦点就还给它」处理——
    // 宁可少抢一次空格，也不要抢走一次真正的键盘激活。
    return true;
  }
}

export interface PlayerShortcutHandlers {
  /** 空格。返回 false 表示这一刻做不到，按键会原样交还给页面。 */
  toggle: () => boolean;
  /** ←/→。delta 为秒，可负。 */
  nudge: (deltaSeconds: number) => boolean;
  /** `[` / `]`。direction 为 -1（慢一档）或 +1（快一档）。 */
  rate?: ((direction: 1 | -1) => boolean) | undefined;
  /** 关掉快捷键（没有可控播放器时）。 */
  enabled: boolean;
}

/** 与老实现相同的 5 秒步长。 */
export const NUDGE_SECONDS = 5;

/** 这一页自己接管的按键。 */
const OWNED_KEYS = new Set([" ", "ArrowLeft", "ArrowRight", "[", "]"]);

/**
 * 焦点是不是落在原生媒体元素上。
 *
 * 只有这一种情形需要提前到捕获阶段动手（理由见文件抬头）：`<video controls>`
 * 与 `<audio controls>` 的原生控件条会在事件冒泡到 document 之前就把方向键
 * 处理掉。导出供测试使用。
 */
export function isNativeMediaElement(target: EventTarget | null): boolean {
  return target instanceof Element && (target.tagName === "VIDEO" || target.tagName === "AUDIO");
}

export function usePlayerShortcuts({
  toggle,
  nudge,
  rate,
  enabled,
}: PlayerShortcutHandlers): void {
  useEffect(() => {
    if (!enabled) return;
    /**
     * 捕获阶段被**我们自己**摁掉的那些事件。
     *
     * 下面的冒泡监听有一条「事件已被别人 preventDefault 就放行」的先到先得
     * 判据；如果不把自己摘出去，捕获阶段那一次 preventDefault 会把自己的
     * 冒泡监听挡在门外，方向键就变成「原生不跳、我们也不跳」。
     */
    const ownPrevented = new WeakSet<KeyboardEvent>();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented && !ownPrevented.has(event)) return;
      const key = event.key;
      if (key !== " " && key !== "ArrowLeft" && key !== "ArrowRight" && key !== "[" && key !== "]") {
        return;
      }
      // activeElement 比 event.target 可靠：空格的 target 在某些浏览器里是 body，
      // 而焦点其实在一个 contenteditable 里。
      if (ownsKeyboard(document.activeElement) || ownsKeyboard(event.target)) return;
      if (
        key === " " &&
        (keyboardFocusedButton(document.activeElement) || keyboardFocusedButton(event.target))
      ) {
        return;
      }

      let handled: boolean;
      if (key === " ") handled = toggle();
      else if (key === "[") handled = rate?.(-1) ?? false;
      else if (key === "]") handled = rate?.(1) ?? false;
      else handled = nudge(key === "ArrowLeft" ? -NUDGE_SECONDS : NUDGE_SECONDS);
      // 只有真的处理了才 preventDefault。做不到时把空格还给页面（滚动一屏），
      // 否则用户会觉得「页面卡住了」。
      if (handled) event.preventDefault();
    };
    /**
     * 捕获阶段，**只**针对焦点落在 `<video>` / `<audio>` 上的那一刻：
     * 把原生控件条那一跳提前摁掉。真正的动作仍然由上面的冒泡监听执行，
     * 所以这里不调用 toggle/nudge，只负责 preventDefault。
     */
    const blockNativeMediaKeys = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!OWNED_KEYS.has(event.key)) return;
      if (!isNativeMediaElement(event.target) && !isNativeMediaElement(document.activeElement)) {
        return;
      }
      ownPrevented.add(event);
      event.preventDefault();
    };
    document.addEventListener("keydown", blockNativeMediaKeys, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", blockNativeMediaKeys, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [toggle, nudge, rate, enabled]);
}
