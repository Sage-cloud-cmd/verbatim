import { expect, test } from "bun:test";
import { apiConfig } from "./config";

test("audio is kept for good unless a retention in whole days is set", () => {
  const retention = (days?: string) => {
    const config = apiConfig({ VERBATIM_MEDIA_RETENTION_DAYS: days });
    return [config.mediaRetentionMs, config.limits.mediaRetentionDays];
  };
  expect(retention()).toEqual([null, null]);
  expect(retention(" ")).toEqual([null, null]);
  expect(retention("14")).toEqual([14 * 86_400_000, 14]);
  for (const bad of ["0", "-3", "1.5", "seven"]) expect(() => retention(bad)).toThrow();
});
