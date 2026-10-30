// Lent keys (`Sponsorship` in the contract) in the words the pages use. The numbers and the
// calendar come from the server and from core; this file only decides what to say about them.
import type { ProviderSlot, SponsoredUse } from "@verbatim/contract";
import { minutesLeft, usageResetsAt } from "@verbatim/core";

/** Minutes as people read them: whole from ten up ("42", "300"), one decimal below ("4.6"). */
export function formatMinutes(minutes: number): string {
  return String(minutes >= 10 ? Math.round(minutes) : Math.round(minutes * 10) / 10);
}

/** "5 小时", "1.5 小时"; null below an hour, where the minutes already say it. */
export function approxHours(minutes: number): string | null {
  return minutes >= 60 ? `${Number((minutes / 60).toFixed(1))} 小时` : null;
}

/**
 * When this month's usage starts over, in the reader's own time: "11 月 1 日 08:00" in China, since
 * months are counted in UTC.
 */
export function formatReset(now: number): string {
  const at = new Date(usageResetsAt(now));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getMonth() + 1} 月 ${at.getDate()} 日 ${two(at.getHours())}:${two(at.getMinutes())}`;
}

export type SponsoredView = {
  /** `used_up`: the month's transcription allowance is gone. */
  tone: "calm" | "used_up";
  title: string;
  /** One or two sentences under the title. */
  text: string;
  /** Minutes used and allowed, when lent speech recognition is in play; else null. */
  meter: { used: number; total: number } | null;
};

/**
 * What the settings page tells a person about lent keys, or null when nothing is lent to them.
 * `own`: the slots they filled themselves. Lent speech recognition is the main path unless they
 * have a primary of their own (then the lent backup only steps in when theirs fails).
 */
export function sponsoredView(
  sponsored: SponsoredUse | null,
  own: readonly ProviderSlot[],
  now: number,
): SponsoredView | null {
  if (sponsored === null || sponsored.slots.length === 0) return null;
  const lent = new Set(sponsored.slots);
  const speech = lent.has("asr_primary") || lent.has("asr_backup");
  const main = speech && !own.includes("asr_primary");
  const notes = lent.has("llm");
  const total = sponsored.monthlyMinutes;
  const left = minutesLeft(total, sponsored.usedMinutes);
  const meter = speech ? { used: sponsored.usedMinutes, total } : null;
  const usage = `每月 ${total} 分钟，本月已用 ${formatMinutes(sponsored.usedMinutes)} 分钟`;

  if (speech && left === 0) {
    return {
      tone: "used_up",
      title: `这个月的 ${total} 分钟用完了`,
      text: main
        ? `${formatReset(now)} 恢复。急着用的话，在下面「语音识别（主）」填自己的 Key 就能接着转录；已有的文字和笔记不受影响。`
        : `站长提供的备用语音识别要到 ${formatReset(now)} 才恢复；你自己的 Key 不受影响。`,
      meter,
    };
  }
  if (main) {
    return {
      tone: "calm",
      title: "不用填 Key 也能用",
      text: notes
        ? `站长提供了语音识别和 AI 笔记，${usage}。`
        : `站长提供了语音识别，${usage}。没有 AI 笔记：想要的话，在下面填自己的 LLM。`,
      meter,
    };
  }
  return {
    tone: "calm",
    title: "没填的部分由站长提供",
    text: speech
      ? `站长提供了备用语音识别${notes ? "和 AI 笔记" : ""}。备用只在你自己的语音识别失败时才用，用到时计入${usage}。`
      : "站长提供了 AI 笔记，不限量。",
    meter,
  };
}
