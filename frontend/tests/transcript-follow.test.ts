/**
 * 钉住播放跟随的三条规则（frontend/src/transcript/follow.ts）。
 *
 * 每一条都对着一个真实浏览器里量出来的毛病：
 *   · 让位判据 —— 旧实现只认 wheel/touchmove，拖滚动条 526ms 后就被抢回去
 *   · 锚点     —— 旧实现 block:'nearest'，活动句常年贴在阅读区 95.7% 处
 *   · 插值     —— timeupdate 4Hz，高亮滞后中位 166ms
 *
 * 跑法：node --test frontend/tests/*.test.ts（Node 24 原生剥类型，无需构建）。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createFollowGate,
  extrapolatePosition,
  FOLLOW_ANCHOR_RATIO,
  FOLLOW_BAND,
  followScrollTop,
  SELF_SCROLL_WINDOW_MS,
} from "../src/transcript/follow.ts";

const VIEW = 600;

test("句子落在中间 60% 里就一个像素都不滚", () => {
  // 中段是 [120, 480]
  assert.equal(
    followScrollTop({ scrollTop: 1000, viewHeight: VIEW, segTop: 200, segBottom: 228 }),
    null,
  );
  assert.equal(
    followScrollTop({ scrollTop: 1000, viewHeight: VIEW, segTop: 121, segBottom: 479 }),
    null,
  );
});

test("走出中段就把上沿锚到阅读区 1/3 处，不是贴着边缘", () => {
  // 句子跑到 520（>480）：目标是让它的上沿落在 600/3 = 200
  const next = followScrollTop({ scrollTop: 1000, viewHeight: VIEW, segTop: 520, segBottom: 548 });
  assert.equal(next, 1000 + 520 - 200);
  // 锚点之后再算一次，应当稳定（不再滚）——否则跟随会每帧抖一下。
  assert.equal(
    followScrollTop({ scrollTop: next as number, viewHeight: VIEW, segTop: 200, segBottom: 228 }),
    null,
  );
});

test("往回走（句子跑到中段上方）同样锚到 1/3，而不是贴顶", () => {
  const next = followScrollTop({ scrollTop: 1000, viewHeight: VIEW, segTop: 40, segBottom: 68 });
  assert.equal(next, 1000 + 40 - 200);
});

test("锚点比例与波段是导出的常量，不是散落的魔数", () => {
  assert.ok(Math.abs(FOLLOW_ANCHOR_RATIO - 1 / 3) < 1e-9);
  assert.equal(FOLLOW_BAND, 0.6);
});

test("夹到可滚范围内，不产生负数或越界的 scrollTop", () => {
  assert.equal(
    followScrollTop({ scrollTop: 10, viewHeight: VIEW, segTop: -400, segBottom: -380 }),
    0,
  );
  assert.equal(
    followScrollTop({
      scrollTop: 900,
      viewHeight: VIEW,
      segTop: 590,
      segBottom: 618,
      maxScrollTop: 1000,
    }),
    1000,
  );
});

test("视口高度不合法时不滚（还没布局完成）", () => {
  assert.equal(followScrollTop({ scrollTop: 0, viewHeight: 0, segTop: 10, segBottom: 30 }), null);
  assert.equal(
    followScrollTop({ scrollTop: 0, viewHeight: VIEW, segTop: Number.NaN, segBottom: 30 }),
    null,
  );
});

/* ── 让位闸 ───────────────────────────────────────────────────────────── */

test("自己发起的滚动不算用户滚动；到位之后离开目标才算用户滚", () => {
  const gate = createFollowGate();
  gate.markSelfScroll(1000, 500);
  // 动画中的中间帧：朝着目标走
  assert.equal(gate.isUserScroll(1010, 200), false);
  assert.equal(gate.isUserScroll(1030, 380), false);
  // 到位
  assert.equal(gate.isUserScroll(1050, 500), false);
  // 到位之后**明显**离开目标才是用户滚的
  assert.equal(gate.isUserScroll(1060, 520), true);
});

/**
 * 真实浏览器回放（诊断记录：ux-audit/fix-d/d-diag3.log）。
 *
 * 一次 710px 的跟随滚动，最后 4px 分了 4 帧才走完。旧实现一进容差就把窗口
 * 清零，于是 3432 / 3433 / 3434 这三帧全被判成用户滚动，跟随在播放开始
 * 538ms 时就自己让位了——而用户一根手指都没动。
 */
test("smooth 动画到位后的收尾帧不算用户滚动（浏览器实测轨迹回放）", () => {
  const gate = createFollowGate();
  const target = 3435;
  const trace = [
    [0, 2724], [4, 2787], [21, 2844], [37, 2896], [54, 2945], [71, 2989],
    [88, 3030], [104, 3068], [121, 3103], [138, 3135], [154, 3164], [171, 3192],
    [187, 3217], [204, 3241], [221, 3262], [237, 3282], [255, 3301], [271, 3317],
    [288, 3333], [304, 3347], [322, 3360], [338, 3371], [355, 3381], [373, 3391],
    [388, 3399], [404, 3406], [421, 3413], [438, 3418], [454, 3423], [471, 3427],
    [488, 3429], [504, 3432], [520, 3433], [538, 3434],
  ] as const;
  gate.markSelfScroll(0, target);
  for (const [now, top] of trace) {
    assert.equal(gate.isUserScroll(now, top), false, `第 ${now}ms（sc=${top}）的自滚被误判成用户滚动`);
  }
  // 动画收尾之后，用户真的拖一把仍然认得出来
  assert.equal(gate.isUserScroll(560, 4634), true);
});

test("自滚窗口里反着滚，判定为用户滚动", () => {
  const gate = createFollowGate();
  gate.markSelfScroll(1000, 500);
  assert.equal(gate.isUserScroll(1010, 200), false);
  // 距离变大 = 用户在往反方向拖
  assert.equal(gate.isUserScroll(1020, 100), true);
});

test("超过自滚窗口的滚动一律算用户的", () => {
  const gate = createFollowGate();
  gate.markSelfScroll(1000, 500);
  assert.equal(gate.isUserScroll(1000 + SELF_SCROLL_WINDOW_MS + 1, 300), true);
});

test("没有登记过自滚时，任何滚动都是用户滚的（拖滚动条、PgDn 走的正是这条）", () => {
  const gate = createFollowGate();
  assert.equal(gate.isUserScroll(1, 120), true);
  gate.markSelfScroll(10, 300);
  gate.reset();
  assert.equal(gate.isUserScroll(20, 200), true);
});

test("长动画期间窗口会被续期，不会中途把自滚判成用户滚", () => {
  const gate = createFollowGate({ windowMs: 200, extendMs: 200 });
  gate.markSelfScroll(0, 1000);
  let now = 0;
  for (let top = 100; top < 1000; top += 100) {
    now += 150;
    assert.equal(gate.isUserScroll(now, top), false, `第 ${now}ms 的自滚被误判成用户滚动`);
  }
});

/* ── 插值 ─────────────────────────────────────────────────────────────── */

test("暂停时（rate=0）不插值，高亮不会自己往前爬", () => {
  assert.equal(extrapolatePosition(100, 5000, 0), 100);
  assert.equal(extrapolatePosition(100, 5000, -1), 100);
});

test("按速率插值，并按倍速缩放", () => {
  assert.equal(extrapolatePosition(100, 200, 1), 100.2);
  assert.equal(extrapolatePosition(100, 200, 1.5), 100.3);
});

test("上报断了也不会一路跑到结尾（有前推上限）", () => {
  assert.equal(extrapolatePosition(100, 60_000, 1, 600), 100.6);
});
