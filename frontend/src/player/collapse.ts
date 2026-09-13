/**
 * 播放器折叠：把「用户的长期偏好」和「这一次跳转的临时展开」分成两件事。
 *
 * 【修的是什么】
 * 折叠状态是按账号持久化的偏好（`vt-player-collapsed`，见 detail/preferences.ts）。
 * 点转录里的时间戳跳转时，收起的播放器要自动露出画面——否则用户只听得见声音、
 * 看不到画面。这一步没错，错的是它顺手把「展开」写进了偏好：
 *
 *     seek: (s) => { const ok = next.seek(s); if (ok && collapsed) onCollapsedChange(false); }
 *                                                                 ↑ 这一句会落盘
 *
 * 于是一个习惯收起播放器、只看文字稿的用户，点一次时间戳，长期偏好就被改成了
 * 「展开」——而他从来没有点过「展开视频」。偏好只应该记录用户**主动表达过**的意愿。
 *
 * 【修法】
 * 屏幕上的折叠状态 = 持久化偏好 −「本次页面会话内的临时展开」。
 *   - 点时间戳跳转 → 只置临时展开位，不写 localStorage；
 *   - 亲手点「展开/收起视频」→ 写偏好，并作废临时展开位（用户刚刚表过态了）。
 *
 * 【临时展开的作用域】
 * 一次页面会话。它活在 DetailPage 的 React state 里，不进 localStorage、不进 URL：
 * 刷新页面、或打开另一条任务的详情页（各页面是独立文档，重新挂载）都会回到 0，
 * 于是用户真正设置的那个偏好重新生效。
 *
 * 这个模块只有纯函数，不 import React、不碰 window——正因为如此它可以被
 * frontend/tests/player-collapse.test.ts 直接跑起来。
 */

/** 用户能对折叠做的两件事。语义不同，落盘与否也就不同。 */
export type CollapseAction =
  /** 亲手按了「展开视频 / 收起视频」。这是表态，要记住。 */
  | { type: "user-toggle"; collapsed: boolean }
  /** 点时间戳跳转顺带露出画面。这是当下的方便，不是长期意愿。 */
  | { type: "seek-reveal" };

export interface CollapseOutcome {
  /** 「本次页面会话内临时展开」的新值。 */
  revealed: boolean;
  /** 要写进持久化偏好的值；`null` = 这次动作不许碰偏好。 */
  persist: "0" | "1" | null;
}

/**
 * 一个动作该怎么落地。
 *
 * 刻意不接收当前状态：两个动作的结果都只由动作本身决定，多一个入参就多一条
 * 「某种状态下 seek 也写偏好」的漂移空间。
 */
export function reduceCollapse(action: CollapseAction): CollapseOutcome {
  if (action.type === "user-toggle") {
    // 用户刚刚亲口说了要展开还是收起，此前的临时展开就此作废。
    return { revealed: false, persist: action.collapsed ? "1" : "0" };
  }
  // 跳转：露出画面，但 persist 必须是 null。改这一行等于把缺陷改回去。
  return { revealed: true, persist: null };
}

/** 此刻屏幕上播放器是不是收着的。临时展开优先于偏好，但只在本次会话内有效。 */
export function collapsedNow(preferred: boolean, revealed: boolean): boolean {
  return preferred && !revealed;
}
