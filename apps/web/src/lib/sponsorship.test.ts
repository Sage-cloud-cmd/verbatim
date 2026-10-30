import { expect, test } from "bun:test";
import type { ProviderSlot, SponsoredUse } from "@verbatim/contract";
import { approxHours, formatMinutes, formatReset, sponsoredView } from "./sponsorship";

// Bun's test runner pins UTC, so the month's reset shows as midnight here.
const OCTOBER = Date.UTC(2026, 9, 15, 12);

function view(
  slots: ProviderSlot[],
  usedMinutes: number,
  own: ProviderSlot[] = [],
  monthlyMinutes = 300,
) {
  const sponsored: SponsoredUse = { slots, monthlyMinutes, usedMinutes };
  return sponsoredView(sponsored, own, OCTOBER);
}

test("nothing is said when nothing is lent to this person", () => {
  expect(sponsoredView(null, [], OCTOBER)).toBeNull();
  // Lending is on, but they filled every slot themselves.
  expect(view([], 12, ["asr_primary", "llm"])).toBeNull();
});

test("lent speech recognition shows the month's allowance; lent notes alone have none", () => {
  expect(view(["asr_primary", "llm"], 42)).toEqual({
    tone: "calm",
    title: "不用填 Key 也能用",
    text: "站长提供了语音识别和 AI 笔记，每月 300 分钟，本月已用 42 分钟。",
    meter: { used: 42, total: 300 },
  });
  expect(view(["asr_primary"], 4.6)?.text).toBe(
    "站长提供了语音识别，每月 300 分钟，本月已用 4.6 分钟。没有 AI 笔记：想要的话，在下面填自己的 LLM。",
  );
  // Their own speech recognition, the site's LLM: nothing is metered, whatever they used before.
  expect(view(["llm"], 300, ["asr_primary"])).toEqual({
    tone: "calm",
    title: "没填的部分由站长提供",
    text: "站长提供了 AI 笔记，不限量。",
    meter: null,
  });
});

test("the allowance counts as used up only when nothing is left, and says when it comes back", () => {
  expect(view(["asr_primary", "llm"], 299.9)?.tone).toBe("calm");
  expect(view(["asr_primary", "llm"], 300)).toEqual({
    tone: "used_up",
    title: "这个月的 300 分钟用完了",
    text: "11 月 1 日 00:00 恢复。急着用的话，在下面「语音识别（主）」填自己的 Key 就能接着转录；已有的文字和笔记不受影响。",
    meter: { used: 300, total: 300 },
  });
  // Past it (the allowance was lowered since): still used up, not negative.
  expect(view(["asr_primary"], 300, [], 120)?.title).toBe("这个月的 120 分钟用完了");
});

test("a lent backup behind the person's own primary is described as a backup, not as the way in", () => {
  const backup = view(["asr_backup", "llm"], 0, ["asr_primary"]);
  expect(backup?.title).toBe("没填的部分由站长提供");
  expect(backup?.text).toBe(
    "站长提供了备用语音识别和 AI 笔记。备用只在你自己的语音识别失败时才用，用到时计入每月 300 分钟，本月已用 0 分钟。",
  );
  expect(view(["asr_backup"], 300, ["asr_primary"])?.text).toBe(
    "站长提供的备用语音识别要到 11 月 1 日 00:00 才恢复；你自己的 Key 不受影响。",
  );
  // Only a backup is lent and they have no primary: it is their way in.
  expect(view(["asr_backup"], 10)?.title).toBe("不用填 Key 也能用");
});

test("minutes and hours are rounded the way people say them", () => {
  expect([0, 4.6, 9.96, 10.4, 299.6].map(formatMinutes)).toEqual(["0", "4.6", "10", "10", "300"]);
  expect([30, 60, 90, 300, 1000].map(approxHours)).toEqual([
    null,
    "1 小时",
    "1.5 小时",
    "5 小时",
    "16.7 小时",
  ]);
  expect(formatReset(Date.UTC(2026, 11, 31, 23, 59))).toBe("1 月 1 日 00:00");
  // Months are counted in UTC; a reader in China sees the reset at eight in the morning.
  const zone = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    expect(formatReset(OCTOBER)).toBe("11 月 1 日 08:00");
  } finally {
    process.env.TZ = zone ?? "Etc/UTC";
  }
});
