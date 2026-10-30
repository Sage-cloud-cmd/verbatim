// Lent keys (`Sponsorship` in the contract): the rules the API, the worker and the pages share.
// Usage is counted in whole seconds of audio, per person, per calendar month in UTC.

/** The allowance until an admin chooses one: 300 minutes (5 hours) of audio a month each. */
export const DEFAULT_SPONSOR_MONTHLY_MINUTES = 300;

/** The month a moment falls in, as `sponsored_usage.month` keeps it: `YYYY-MM`, UTC. */
export function usageMonth(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

/** When the month `ms` falls in ends: everyone's usage starts from zero again. */
export function usageResetsAt(ms: number): number {
  const at = new Date(ms);
  return Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1);
}

/** What transcribing audio of this length takes from the allowance: its seconds, rounded up. */
export function meteredSeconds(durationMs: number): number {
  return Math.max(0, Math.ceil(durationMs / 1000));
}

/**
 * Whether `seconds` more would take a person past the month's allowance; landing exactly on it
 * does not. `usedSeconds` is what was charged plus what is being transcribed right now.
 */
export function overAllowance(
  monthlyMinutes: number,
  usedSeconds: number,
  seconds: number,
): boolean {
  return usedSeconds + seconds > monthlyMinutes * 60;
}

/** Seconds as minutes to one decimal place, the way responses and messages give them. */
export function minutesOf(seconds: number): number {
  return Math.round(seconds / 6) / 10;
}

/** What is left of the month's allowance, in minutes to one decimal place, never below zero. */
export function minutesLeft(monthlyMinutes: number, usedMinutes: number): number {
  return Math.max(0, Math.round((monthlyMinutes - usedMinutes) * 10) / 10);
}

/**
 * The detail of a `sponsor_quota_exceeded` failure: the numbers behind it, for the person to read
 * under 「这个月的免费转录额度用完了」.
 */
export function quotaExceededDetail(input: {
  monthlyMinutes: number;
  /** Charged this month. */
  usedSeconds: number;
  /** The person's other videos being transcribed on lent keys right now. */
  inFlightSeconds: number;
  /** This video. */
  seconds: number;
}): string {
  const inFlight =
    input.inFlightSeconds > 0 ? `，另有 ${minutesOf(input.inFlightSeconds)} 分钟正在转录` : "";
  return `每月 ${input.monthlyMinutes} 分钟，本月已用 ${minutesOf(input.usedSeconds)} 分钟${inFlight}，这个视频 ${minutesOf(input.seconds)} 分钟，超出了。`;
}
