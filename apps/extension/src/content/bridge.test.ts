import { expect, test } from "bun:test";
import { answerPage, type BridgeDeps } from "./bridge";

const PAIR = { type: "verbatim.pair", token: "token-aaaaaaaa" } as const;
const PING = { type: "verbatim.ping" } as const;

/** A bridge whose background answers `background` (or throws it), alive while `state.alive`. */
function bridge(background: unknown, state = { alive: true }) {
  const asked: string[] = [];
  const deps: BridgeDeps = {
    ask: async (message) => {
      asked.push(message.type);
      if (background instanceof Error) throw background;
      return background as never;
    },
    alive: () => state.alive,
    lost: (error) => !state.alive || /context invalidated/i.test(String(error)),
    version: () => "0.2.3",
  };
  return { deps, asked };
}

test("a bridge orphaned while pairing stays silent instead of refusing", async () => {
  const state = { alive: true };
  const { deps } = bridge(new Error("Extension context invalidated."), state);
  const answer = answerPage(PAIR, deps);
  state.alive = false;
  expect(await answer).toBeNull();
});

test("an orphaned bridge answers nothing and asks nobody", async () => {
  const { deps, asked } = bridge({ ok: true, paired: true }, { alive: false });
  expect(await answerPage(PAIR, deps)).toBeNull();
  expect(await answerPage(PING, deps)).toBeNull();
  expect(asked).toEqual([]);
});

test("a live extension says yes, or no, as the background decided", async () => {
  expect(await answerPage(PAIR, bridge({ ok: true }).deps)).toEqual({
    type: "verbatim.pair_result",
    ok: true,
  });
  expect(await answerPage(PAIR, bridge({ ok: false }).deps)).toEqual({
    type: "verbatim.pair_result",
    ok: false,
  });
  // The background could not be reached at all: the live extension did not take the token.
  expect(await answerPage(PAIR, bridge(new Error("no answer")).deps)).toEqual({
    type: "verbatim.pair_result",
    ok: false,
  });
  expect(await answerPage(PING, bridge({ paired: false }).deps)).toEqual({
    type: "verbatim.present",
    paired: false,
    version: "0.2.3",
  });
});
