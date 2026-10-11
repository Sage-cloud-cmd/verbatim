import { expect, test } from "bun:test";
import { JobFailure } from "@verbatim/core";
import { HttpFailure, type HttpProblem } from "../failures";
import { Gate } from "../pool";
import { withPatience } from "./patience";

const status = (code: number, name: string | null = null): HttpProblem => ({
  kind: "status",
  status: code,
  code: name,
});

/**
 * A chunk whose rounds fail `failures` times with `error` and then come back with words, through
 * a gate of 8 lanes: how it ended, after how many rounds, and how many lanes are left.
 */
async function chunk(error: unknown, failures = 1, timeScale = 0.0001) {
  const gate = new Gate(8);
  let rounds = 0;
  const outcome = await withPatience(gate, new AbortController().signal, timeScale, async () => {
    rounds++;
    if (rounds <= failures) throw error;
    return "words";
  }).catch((thrown: unknown) => thrown);
  return { outcome, rounds, lanes: gate.limit };
}

test.each([
  ["too many requests", status(429, "Throttling.RateQuota")],
  ["a server error", status(503)],
])("%s: the chunk is tried again after a wait, with half the lanes", async (_, problem) => {
  expect(await chunk(new HttpFailure(problem))).toEqual({ outcome: "words", rounds: 2, lanes: 4 });
});

test("a failed connection: the chunk is tried again after a wait, the lanes stay", async () => {
  const dropped = new HttpFailure({ kind: "network" });
  expect(await chunk(dropped)).toEqual({ outcome: "words", rounds: 2, lanes: 8 });
});

test.each([
  ["a timeout", new HttpFailure({ kind: "timeout" })],
  ["a response that outlasted its deadline", new HttpFailure({ kind: "deadline" })],
  ["an empty balance", new HttpFailure(status(429, "insufficient_quota"))],
  ["a refused key", new HttpFailure(status(401))],
  ["a request the provider will not take", new HttpFailure(status(400, "InvalidParameter"))],
  ["a broken response", new HttpFailure({ kind: "invalid" })],
  ["a failure of our own (ffmpeg)", new JobFailure("internal", "音频切块失败")],
])("%s is not tried again", async (_, error) => {
  expect(await chunk(error)).toEqual({ outcome: error, rounds: 1, lanes: 8 });
});

test("patience runs out after three waits, each longer than the one before", async () => {
  const busy = new HttpFailure(status(502));
  const startedAt = performance.now();
  // Pauses of 10, 20 and 40 ms at this scale.
  expect(await chunk(busy, 99, 0.001)).toEqual({ outcome: busy, rounds: 4, lanes: 1 });
  expect(performance.now() - startedAt).toBeGreaterThanOrEqual(65);
});

test("an abort during a wait ends the chunk at once", async () => {
  const controller = new AbortController();
  let rounds = 0;
  const run = withPatience(new Gate(2), controller.signal, 1, async () => {
    rounds++;
    throw new HttpFailure(status(503));
  });
  await Bun.sleep(5);
  controller.abort();
  await expect(run).rejects.toMatchObject({ code: "canceled" });
  expect(rounds).toBe(1);
});
