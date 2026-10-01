import { expect, test } from "bun:test";
import { latestEvery } from "./throttle";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("values pushed together go out as one, then the newest per interval; none after stop", async () => {
  const written: string[] = [];
  const live = latestEvery<string>(40, (value) => written.push(value));
  live.push("a");
  live.push("ab");
  await pause(5);
  expect(written).toEqual(["ab"]);
  live.push("abc");
  live.push("abcd");
  expect(written).toEqual(["ab"]);
  await pause(60);
  expect(written).toEqual(["ab", "abcd"]);
  await pause(60);
  // Nothing new arrived, so nothing is written again; the next value goes out at once.
  expect(written).toEqual(["ab", "abcd"]);
  live.push("abcde");
  await pause(5);
  expect(written).toEqual(["ab", "abcd", "abcde"]);
  live.push("abcdef");
  live.stop();
  await pause(60);
  live.push("abcdefg");
  await pause(5);
  expect(written).toEqual(["ab", "abcd", "abcde"]);
});
