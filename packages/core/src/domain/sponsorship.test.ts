import { expect, test } from "bun:test";
import {
  meteredSeconds,
  minutesLeft,
  minutesOf,
  overAllowance,
  quotaExceededDetail,
  usageMonth,
  usageResetsAt,
} from "./sponsorship";

test("usage is kept by calendar month in UTC, whatever the server's own time zone", () => {
  // The test runner pins UTC; a server in China would not be.
  const zone = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    // 23:59:59 on 31 October in UTC is already the morning of 1 November there.
    const lastSecond = Date.UTC(2026, 9, 31, 23, 59, 59);
    expect(new Date(lastSecond).getMonth()).toBe(10);
    expect(usageMonth(lastSecond)).toBe("2026-10");
    expect(usageMonth(lastSecond + 1_000)).toBe("2026-11");
    expect(usageResetsAt(lastSecond)).toBe(lastSecond + 1_000);
    // December rolls over into January of the next year.
    expect(usageMonth(Date.UTC(2026, 11, 31, 12))).toBe("2026-12");
    expect(usageResetsAt(Date.UTC(2026, 11, 31, 12))).toBe(Date.UTC(2027, 0, 1));
  } finally {
    process.env.TZ = zone ?? "Etc/UTC";
  }
});

test("a transcription that lands exactly on the allowance fits; one second more does not", () => {
  // 10 minutes a month = 600 seconds.
  expect(overAllowance(10, 579, 21)).toBe(false);
  expect(overAllowance(10, 580, 21)).toBe(true);
  expect(overAllowance(10, 600, 0)).toBe(false);
  // Part of a second counts as a whole one, so what is charged is never less than what ran.
  expect(meteredSeconds(21_000)).toBe(21);
  expect(meteredSeconds(21_001)).toBe(22);
  expect(meteredSeconds(0)).toBe(0);
});

test("minutes are given to one decimal place and what is left never goes below zero", () => {
  expect(minutesOf(21)).toBe(0.4);
  expect(minutesOf(600)).toBe(10);
  expect(minutesLeft(300, 295.4)).toBe(4.6);
  expect(minutesLeft(300, 300)).toBe(0);
  expect(minutesLeft(300, 312.5)).toBe(0);
});

test("the quota failure spells out the allowance, what is used and the video's length", () => {
  const numbers = { monthlyMinutes: 300, usedSeconds: 295 * 60, seconds: 12 * 60 };
  expect(quotaExceededDetail({ ...numbers, inFlightSeconds: 0 })).toBe(
    "每月 300 分钟，本月已用 295 分钟，这个视频 12 分钟，超出了。",
  );
  expect(quotaExceededDetail({ ...numbers, usedSeconds: 0, inFlightSeconds: 290 * 60 })).toBe(
    "每月 300 分钟，本月已用 0 分钟，另有 290 分钟正在转录，这个视频 12 分钟，超出了。",
  );
});
