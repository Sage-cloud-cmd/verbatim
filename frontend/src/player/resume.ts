/**
 * 「上次听到哪儿」的纯规则。
 *
 * 实测（审计 AF）：离开页面时 currentTime=500s，从工作台绕一圈回来 ct=0，
 * 直接刷新也是 0。一条 12 分钟的转录，每次回来都要自己拖回去——而这个页面
 * 的核心用途恰恰是「分几次听完一条长内容」。
 *
 * 三条判据都在这里，理由各不相同：
 *   · 少于 10 秒不续：那是「刚点开就走」，续到 7 秒只会让人以为进度条坏了。
 *   · 离结尾 15 秒以内不续：已经听完了，续播等于每次回来都停在片尾。
 *   · 续播必须是**可撤销**的：页面上要有一句「已从 07:00 继续 · 从头开始」，
 *     否则用户会以为深链或分享的时间点失效了。这条由调用方渲染，
 *     本文件只负责说「该不该续、续到哪一秒」。
 *
 * 不 import React、不碰 window，frontend/tests/player-resume.test.ts 直接跑。
 */

/** 短于这个秒数不值得续。 */
export const RESUME_MIN_SECONDS = 10;

/** 距离结尾这么近就当已经听完。 */
export const RESUME_END_MARGIN_SECONDS = 15;

/** 播放中每隔这么久写一次进度。pause 时额外补一次。 */
export const RESUME_WRITE_INTERVAL_MS = 5000;

export interface ResumeDecision {
  /** 要不要续播。 */
  resume: boolean;
  /** 续到第几秒。resume 为 false 时是 0。 */
  seconds: number;
  /** 不续的原因，写给测试和日后的自己看。 */
  reason: "ok" | "too-early" | "finished" | "none" | "deeplink";
}

export interface ResumeInput {
  /** 偏好里读出来的秒数（可能是 null / 空串 / 垃圾）。 */
  saved: number | null;
  /** 媒体总时长，拿不到就传 null（B 站 / 抖音读不到）。 */
  duration: number | null;
  /** 地址里带了 `#t=`。深链是用户此刻的明确意图，永远压过上次的进度。 */
  deepLink?: number | null | undefined;
}

export function decideResume({ saved, duration, deepLink }: ResumeInput): ResumeDecision {
  if (deepLink !== null && deepLink !== undefined) {
    return { resume: false, seconds: 0, reason: "deeplink" };
  }
  if (saved === null || !Number.isFinite(saved) || saved <= 0) {
    return { resume: false, seconds: 0, reason: "none" };
  }
  if (saved < RESUME_MIN_SECONDS) {
    return { resume: false, seconds: 0, reason: "too-early" };
  }
  if (
    duration !== null &&
    Number.isFinite(duration) &&
    duration > 0 &&
    saved >= duration - RESUME_END_MARGIN_SECONDS
  ) {
    return { resume: false, seconds: 0, reason: "finished" };
  }
  return { resume: true, seconds: saved, reason: "ok" };
}

/** 偏好里存的是字符串。读不出正数就当没存过。 */
export function readSavedTime(raw: string | null | undefined): number | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** 写回偏好：一位小数就够了，秒以下的精度对「继续听」没有意义。 */
export function writeSavedTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0";
  return seconds.toFixed(1);
}
