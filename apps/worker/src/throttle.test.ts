import { expect, test } from "bun:test";
import { latestEvery } from "./throttle";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the first value at once, then the newest one per interval; none after stop", async () => {
  const written: string[] = [];
  const draft = latestEvery<string>(40, (value) => written.push(value));
  draft.push("a");
  draft.push("ab");
  draft.push("abc");
  expect(written).toEqual(["a"]);
  await pause(60);
  expect(written).toEqual(["a", "abc"]);
  await pause(60);
  // Nothing new arrived, so nothing is written again; the next value waits out the interval.
  expect(written).toEqual(["a", "abc"]);
  draft.push("abcd");
  expect(written).toEqual(["a", "abc", "abcd"]);
  draft.push("abcde");
  draft.stop();
  await pause(60);
  draft.push("abcdef");
  expect(written).toEqual(["a", "abc", "abcd"]);
});
