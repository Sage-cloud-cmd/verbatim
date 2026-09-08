/**
 * 播放跟随的**纯算术与状态机**。
 *
 * 拆出来的理由与 player/seam.ts 相同：这几条规则一旦漂移，屏幕上不会报错，
 * 只会变成「我明明在往回读，它非要把我拽回去」这类说得出难受、说不出原因的
 * 手感问题。本文件不 import React、也不碰 window，因此
 * frontend/tests/transcript-follow.test.ts 可以直接把它跑起来。
 *
 * ── 三条规则，每一条都对着一个实测数值 ────────────────────────────────
 *
 * 1. **用户一动就让位，而且不再抢回来。**
 *    旧实现只认 wheel / touchmove，拖滚动条和 PgDn 都不算「用户在滚」——
 *    实测拖一次滚动条 526ms 之后跟随就把画面拽回去了。而认得出的那条路
 *    （滚轮）也只让位 5 秒，5 秒一到一次跳 540px。
 *    改成监听滚动容器的 `scroll` 事件（拖滚动条、键盘、滚轮、触摸全都产生它），
 *    用「这一次滚动是不是我自己发起的」把自滚摘出去（见 createFollowGate），
 *    剩下的一律算用户。让位之后**没有定时器**会把它收回来——恢复只有一条路：
 *    用户自己按面板头上那颗「回到正在播的这一句」（或 `.` 键）。
 *
 * 2. **锚在阅读区上 1/3，且只有走出中间 60% 才滚。**
 *    旧实现用 `block:'nearest'`：它的定义就是「用最小的位移把元素弄进视野」，
 *    于是正在播的那一句**常年贴着阅读区下边缘**（实测跟随稳定后落在 95.7%），
 *    下一句永远在屏幕外——「边听边读」里读者最需要看到的恰恰是下一句。
 *    改成：句子完整落在中间 60% 就一个像素都不动（读者的眼睛自己会跟）；
 *    一旦走出去，把它的上沿放到阅读区高度的 1/3 处，前文留 1/3、后文留 2/3。
 *
 * 3. **高亮位置在两次上报之间用速率插值。**
 *    本地媒体的 timeupdate 约 4Hz，实测「这一句真的开始了」到「它亮起来」的
 *    滞后中位 166ms（量化误差，不是计算慢）。跟随时按 rAF 把
 *    `pos + 已过时间 × 播放速率` 推一次，滞后压到一帧。
 *    速率由播放器如实上报：暂停时是 0，于是暂停后高亮不会自己往前爬。
 */

/** 活动句锚点：阅读区高度的 1/3 处。 */
export const FOLLOW_ANCHOR_RATIO = 1 / 3;

/** 中间这一段比例内不滚。0.6 = 中间 60%，上下各留 20% 的余量。 */
export const FOLLOW_BAND = 0.6;

/**
 * 自滚窗口。我们自己发起一次 smooth 滚动之后，这段时间里朝着目标走的
 * scroll 事件都算自滚。
 *
 * ⚠ 不能取 0：smooth 滚动在整个动画期间持续派发 scroll，用「一次就够」的
 * 标志会让动画的第二帧被当成用户滚动，跟随刚滚一下就自己关掉了。
 */
export const SELF_SCROLL_WINDOW_MS = 600;

/** 自滚窗口内每收到一帧朝目标走的滚动，就把窗口再续这么久。 */
export const SELF_SCROLL_EXTEND_MS = 140;

/** 到目标多少像素以内算「已经到位」。smooth 滚动的落点常有亚像素误差。 */
export const SELF_SCROLL_TOLERANCE = 4;

/**
 * 「到位」之后还要再把窗口留这么久。
 *
 * ⚠ 这一条是真实浏览器验证补出来的，单测里量不到：smooth 滚动**收敛到目标
 * 附近之后还会继续吐帧**。实测一次 710px 的跟随滚动，最后 4px 分了 4 帧、
 * 约 50ms 才走完（…3427 → 3429 → 3432 → 3433 → 3434）。
 *
 * 早先的实现一进 tolerance 就把 target 清成 null、窗口清零，于是紧接着的
 * 那几帧全都落到「没有登记过自滚」那一条上，被判成用户滚动——跟随在自己
 * 第一次滚动的半途就让位了。浏览器实测：播放开始 538ms 后「回到正在播的
 * 这一句」就亮了起来，而用户一根手指都没动过；此后 9 秒里滚动条一动不动，
 * 因为让位按设计是不会自动收回的。
 *
 * 所以到位之后留一段安静期：期间贴着目标的滚动仍算自滚，真正的用户滚动
 * 会因为「明显远离目标」在下面那一条上被认出来，不必等窗口过期。
 */
export const SELF_SCROLL_SETTLE_MS = 180;

export interface FollowInput {
  /** 滚动容器当前的 scrollTop。 */
  scrollTop: number;
  /** 滚动容器的可视高度（clientHeight）。 */
  viewHeight: number;
  /** 活动句上沿相对**可视区顶部**的偏移（= 句子 rect.top − 容器 rect.top）。 */
  segTop: number;
  /** 活动句下沿，同一坐标系。 */
  segBottom: number;
  /** 可滚到的最大 scrollTop（scrollHeight − clientHeight）。省略则不夹上界。 */
  maxScrollTop?: number | undefined;
  anchorRatio?: number | undefined;
  band?: number | undefined;
}

/**
 * 跟随时该把滚动条挪到哪里。返回 `null` = 一个像素都不要动。
 *
 * 「不要动」是这个函数最重要的返回值：读者的视线本来就在往下走，
 * 只要那一句还在中段，任何滚动都是在跟他抢。
 */
export function followScrollTop(input: FollowInput): number | null {
  const {
    scrollTop,
    viewHeight,
    segTop,
    segBottom,
    maxScrollTop,
    anchorRatio = FOLLOW_ANCHOR_RATIO,
    band = FOLLOW_BAND,
  } = input;
  if (!Number.isFinite(viewHeight) || viewHeight <= 0) return null;
  if (!Number.isFinite(segTop) || !Number.isFinite(segBottom)) return null;

  const margin = (1 - band) / 2;
  const bandTop = viewHeight * margin;
  const bandBottom = viewHeight * (1 - margin);
  if (segTop >= bandTop && segBottom <= bandBottom) return null;

  let next = scrollTop + segTop - viewHeight * anchorRatio;
  if (next < 0) next = 0;
  if (maxScrollTop !== undefined && Number.isFinite(maxScrollTop) && next > maxScrollTop) {
    next = Math.max(0, maxScrollTop);
  }
  const rounded = Math.round(next);
  // 已经在目标上（±1px）就别再发一次滚动：那会白白点亮一次自滚窗口。
  return Math.abs(rounded - scrollTop) <= 1 ? null : rounded;
}

/**
 * 「这一次 scroll 事件是我自己发起的，还是用户滚的？」
 *
 * 这是整条跟随逻辑里唯一有状态的部分，也是旧实现绕不过去才改用
 * wheel/touchmove 的原因。这里用「时间窗 + 是否朝着我给的目标走」两条一起判：
 * 时间窗覆盖 smooth 动画的持续时间，方向判据保证「窗口内用户反着滚」
 * 仍然会被认出来。
 */
export interface FollowGate {
  /** 我们即将发起一次滚动。`target` 是目标 scrollTop。 */
  markSelfScroll: (now: number, target: number) => void;
  /** 收到一个 scroll 事件。返回 true 表示这是**用户**滚的。 */
  isUserScroll: (now: number, scrollTop: number) => boolean;
  /** 丢掉自滚状态（切视图、换任务、组件卸载）。 */
  reset: () => void;
}

export interface FollowGateOptions {
  windowMs?: number | undefined;
  extendMs?: number | undefined;
  tolerance?: number | undefined;
  settleMs?: number | undefined;
}

export function createFollowGate(options: FollowGateOptions = {}): FollowGate {
  const windowMs = options.windowMs ?? SELF_SCROLL_WINDOW_MS;
  const extendMs = options.extendMs ?? SELF_SCROLL_EXTEND_MS;
  const tolerance = options.tolerance ?? SELF_SCROLL_TOLERANCE;
  const settleMs = options.settleMs ?? SELF_SCROLL_SETTLE_MS;

  let until = 0;
  let target: number | null = null;
  let distance = Infinity;

  const forget = () => {
    target = null;
    until = 0;
    distance = Infinity;
  };

  return {
    markSelfScroll(now, next) {
      until = now + windowMs;
      target = next;
      distance = Infinity;
    },
    isUserScroll(now, scrollTop) {
      if (target === null || now > until) return true;
      const gap = Math.abs(scrollTop - target);
      if (gap <= tolerance) {
        // 到位了——但**窗口不能就此结束**：动画收敛到目标附近之后还会再吐
        // 几帧（见 SELF_SCROLL_SETTLE_MS）。留一段安静期，期间贴着目标的
        // 滚动仍然算自滚；用户真的动了手，会在下面那条「远离目标」上被认出来。
        distance = Math.min(distance, gap);
        until = now + settleMs;
        return false;
      }
      if (gap > distance) {
        // 已经走出容差、而且在**远离**目标：这只能是用户在反着滚。
        // ⚠ 容差之内不走这一条：动画在目标附近来回一两个像素是常态，
        // 把那种抖动判成用户滚动，就又回到「跟随自己让位」的老毛病上了。
        forget();
        return true;
      }
      distance = gap;
      until = Math.max(until, now + extendMs);
      return false;
    },
    reset: forget,
  };
}

/**
 * 两次位置上报之间的插值。
 *
 * @param seconds  播放器最后一次上报的位置
 * @param elapsedMs 从那一次上报到现在过了多久
 * @param rate     播放速率。**暂停时必须是 0**，否则高亮会在暂停后继续往前爬。
 * @param maxAheadMs 最多往前推多久。上报断了（切标签页、缓冲）时这条兜底，
 *                   免得高亮一路跑到视频结尾。
 */
export function extrapolatePosition(
  seconds: number,
  elapsedMs: number,
  rate: number,
  maxAheadMs = 600,
): number {
  if (!Number.isFinite(seconds)) return 0;
  if (!Number.isFinite(rate) || rate <= 0) return seconds;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return seconds;
  const ahead = Math.min(elapsedMs, maxAheadMs);
  return seconds + (ahead / 1000) * rate;
}
