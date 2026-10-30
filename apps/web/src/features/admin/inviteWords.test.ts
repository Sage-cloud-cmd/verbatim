import { expect, test } from "bun:test";
import { inviteCode } from "../join/code";
import { inviteWords } from "./inviteWords";

const NOW = Date.parse("2026-10-05T04:00:00.000Z");
const DAY = 86_400_000;
const CODE = `${"Ab3_-".repeat(8)}xyz`;
const invite = (daysLeft: number) => ({
  url: `https://verbatim.example.test/join#${CODE}`,
  expiresAt: new Date(NOW + daysLeft * DAY).toISOString(),
});

test("the words to send end with the whole link, and the join page reads its code back", () => {
  const words = inviteWords(invite(7), false, NOW);
  expect(words.endsWith(invite(7).url)).toBe(true);
  expect(inviteCode.fromHash(new URL(words.slice(words.indexOf("https://"))).hash)).toBe(CODE);
});

test("they name DeepTutor only when new accounts go there, and say how long the link lasts", () => {
  const said = (daysLeft: number, deeptutor: boolean) => {
    const words = inviteWords(invite(daysLeft), deeptutor, NOW);
    return [
      words.includes("DeepTutor"),
      words.includes("Verbatim"),
      /（(.+?有效)）/.exec(words)?.[1],
    ];
  };
  expect([said(7, true), said(7, false), said(2.5, false), said(0.4, false)]).toEqual([
    [true, false, "7 天内有效"],
    [false, true, "7 天内有效"],
    [false, true, "3 天内有效"],
    [false, true, "24 小时内有效"],
  ]);
});
