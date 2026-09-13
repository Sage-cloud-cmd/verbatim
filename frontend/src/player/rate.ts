/**
 * 播放倍速的纯算术。
 *
 * 边听边读时「听不清就慢一点、听腻了就快一点」是每分钟都可能用一次的动作，
 * 而原生 `<video>` 的倍速藏在控件条右端那颗齿轮里——iframe 播放器（B 站 /
 * YouTube / 抖音）那颗齿轮我们连碰都碰不到。所以倍速必须是页面自己的控件。
 *
 * 与 seam.ts / follow.ts 同一条纪律：不 import React、不碰 window，
 * frontend/tests/player-rate.test.ts 直接跑。
 */

/** 可选倍速。刻意不做无级调速：读者要的是「慢一点」，不是 1.13×。 */
export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const;

export const DEFAULT_RATE = 1;

export function clampRate(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RATE;
  // 落到最近的一档，而不是夹到区间：偏好里存了 1.1 时，用户下一次按 `]`
  // 应该得到 1.25 而不是从 1.1 起算一个不在档位上的数。
  let best: number = DEFAULT_RATE;
  let gap = Infinity;
  for (const rate of PLAYBACK_RATES) {
    const d = Math.abs(rate - value);
    if (d < gap) {
      gap = d;
      best = rate;
    }
  }
  return best;
}

/**
 * `[` / `]` 的一步。到头就停在两端，不回绕——回绕会让「一路按 `]` 加速」
 * 在最快的那一档突然变成最慢的那一档。
 */
export function stepRate(current: number, direction: 1 | -1): number {
  const at = PLAYBACK_RATES.indexOf(clampRate(current) as (typeof PLAYBACK_RATES)[number]);
  const next = Math.max(0, Math.min(PLAYBACK_RATES.length - 1, at + direction));
  return PLAYBACK_RATES[next] ?? DEFAULT_RATE;
}

/** 药丸上的文字。1 写成 `1×`，1.25 写成 `1.25×`，不带多余的 0。 */
export function rateLabel(rate: number): string {
  const value = clampRate(rate);
  return `${Number.isInteger(value) ? value : String(value)}×`;
}

/** 偏好里存的是字符串。读不出数字就回到 1，绝不让倍速变成 NaN（那会静音卡死）。 */
export function readRate(raw: string | null | undefined): number {
  const text = String(raw ?? "").trim();
  if (!text) return DEFAULT_RATE;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_RATE;
  return clampRate(value);
}

export function writeRate(rate: number): string {
  return String(clampRate(rate));
}
