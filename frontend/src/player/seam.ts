/**
 * 画面高度手柄（接缝）的纯算术。
 *
 * 拆出来的理由与 collapse.ts 相同：这几条规则一旦漂移，屏幕上不会报错，
 * 只会变成「拖不动」「轻轻一碰就收起」「松手之后高度自己跳一下」这类
 * 用户说得出难受、说不出原因的手感问题。
 *
 * 高度是**相对左栏可视高度的百分比**，不是像素：窗口一换大小，像素值就
 * 意味着完全不同的版面比例，而用户记住的是「画面占上面小半屏」。
 *
 * 本文件不 import React、也不碰 window，因此可以被
 * frontend/tests/player-seam.test.ts 直接跑起来。
 */

/** 合法区间。低于 20% 的画面已经看不清内容，高于 65% 转录只剩两三行。 */
export const SEAM_MIN = 20;
export const SEAM_MAX = 65;
/** 与 detail/preferences.ts 的 vt-player-height 默认值必须一致。 */
export const SEAM_DEFAULT = 42;

/**
 * 拖到低于这个百分比就当成「用户想把画面收起来」。
 *
 * 没有这个阈值，用户往上拖到底只能得到一条 20% 高的窄缝，而他此刻想要的
 * 明明是「不看画面、专心读字」——那还得再去找另一个开关。
 */
export const SEAM_SNAP = 12;

/** 指针总位移小于它（px）算一次点击，不算一次拖动。 */
export const SEAM_CLICK_SLOP = 4;

/** 键盘一步调多少。4% 在 900px 高的窗口上约 36px，一眼看得出变化。 */
export const SEAM_STEP = 4;

/** 夹到合法区间。非数字回落到默认值，而不是回落到 0（那等于悄悄收起画面）。 */
export function clampHeight(value: number, max: number = SEAM_MAX): number {
  if (!Number.isFinite(value)) return Math.min(SEAM_DEFAULT, max);
  return Math.max(SEAM_MIN, Math.min(max, value));
}

/**
 * 这条量程真正的上界：**画面自然高度**换算成的百分比。
 *
 * 画面有 aspect-ratio，高度上限一旦超过「宽 ÷ 比例」，再往下拖屏幕上一个像素
 * 都不会变——但偏好还在被改。实测（审计 AC）：左栏 796px 高，画面自然高度
 * 只有 282px（= 35%），而接缝的名义量程是 20%–65%；用户从 35% 拖到 53%，
 * 画面纹丝不动，松手后 `vt-player-height` 却从 42 变成了 53。
 * 那是一次**看不见的设置改动**：下次窗口变大，画面会莫名其妙比记忆中更高。
 *
 * 所以上界要按内容夹住：拖到自然高度就到底了，手感上「顶住了」，
 * 偏好里也不会留下一个用户从没看到过效果的数。
 *
 * @param paneHeight   左栏可视高度（px）
 * @param naturalPx    画面在当前宽度下的自然高度（px）= 舞台宽 ÷ 比例
 */
export function maxUsefulHeight(paneHeight: number, naturalPx: number): number {
  if (!(paneHeight > 0) || !(naturalPx > 0) || !Number.isFinite(paneHeight) || !Number.isFinite(naturalPx)) {
    return SEAM_MAX;
  }
  const percent = (naturalPx / paneHeight) * 100;
  // 下界仍是 SEAM_MIN：画面再矮也得留出看得见的一条，否则「拖不动」。
  return Math.max(SEAM_MIN, Math.min(SEAM_MAX, Math.round(percent * 10) / 10));
}

/**
 * 指针此刻落在左栏的第几个百分点。
 *
 * 下界刻意是 0 而不是 SEAM_MIN：低于 SEAM_SNAP 的那一段是「收起」的入口，
 * 先夹到 20 就永远走不到收起。上界仍是 SEAM_MAX。
 */
export function heightFromPointer(
  pointerY: number,
  paneTop: number,
  paneHeight: number,
  max: number = SEAM_MAX,
): number {
  if (!(paneHeight > 0)) return Math.min(SEAM_DEFAULT, max);
  const percent = ((pointerY - paneTop) / paneHeight) * 100;
  if (!Number.isFinite(percent)) return Math.min(SEAM_DEFAULT, max);
  return Math.max(0, Math.min(max, percent));
}

/** 这个百分比该不该显示成「收起」。 */
export function shouldCollapse(percent: number): boolean {
  return percent < SEAM_SNAP;
}

/** 这一次按下 → 抬起，是点击还是拖动。 */
export function isClick(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < SEAM_CLICK_SLOP;
}

/** 键盘调节。dx 为正 = 画面变高。 */
export function stepHeight(current: number, delta: number, max: number = SEAM_MAX): number {
  return clampHeight(clampHeight(current, max) + delta, max);
}

/**
 * 偏好里存的是字符串。读不出数字就用默认值，绝不让画面高度变成 NaN。
 *
 * ⚠ 空串必须**先**挡掉：`Number("")` 和 `Number(null)` 都是 0，直接交给
 * clampHeight 会得到下界 20，于是「偏好还没写过」的用户一进页面就拿到一个
 * 比默认矮一半的画面，而他从来没调过。
 */
export function readHeight(raw: string | null | undefined, max: number = SEAM_MAX): number {
  const text = String(raw ?? "").trim();
  if (!text) return Math.min(SEAM_DEFAULT, max);
  return clampHeight(Number(text), max);
}

/** 写回偏好的形式：整数百分比，与 vt-detail-left-pane 的写法一致。 */
export function writeHeight(percent: number, max: number = SEAM_MAX): string {
  return String(Math.round(clampHeight(percent, max)));
}
