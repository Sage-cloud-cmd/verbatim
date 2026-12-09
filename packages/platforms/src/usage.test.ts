import { expect, test } from "bun:test";
import { Tally, usageOf } from "./usage";

test("usage is read from 百炼's own API or an OpenAI-style answer; anything else is no count", () => {
  expect(usageOf({ usage: { input_tokens: 78, output_tokens: 16, total_tokens: 94 } })).toEqual({
    input: 78,
    output: 16,
  });
  expect(usageOf({ usage: { prompt_tokens: 1200, completion_tokens: 300 } })).toEqual({
    input: 1200,
    output: 300,
  });
  for (const payload of [
    null,
    {},
    { usage: null },
    { usage: { input_tokens: 78 } },
    { usage: { input_tokens: "78", output_tokens: 16 } },
    { usage: { input_tokens: -1, output_tokens: 16 } },
    { usage: { input_tokens: 1.5, output_tokens: 16 } },
  ]) {
    expect(usageOf(payload)).toBeNull();
  }
});

test("a tally adds what was said and counts the answers that said nothing, once any said something", () => {
  const counted = new Tally();
  counted.add({ input: 46_800, output: 8_600 });
  counted.add({ input: 1_000, output: 200 });
  expect(counted.line()).toBe("用量：2 次请求，输入 47,800 Token，输出 8,800 Token");
  const tally = new Tally();
  expect(tally.line()).toBeNull();
  // Nothing said by anyone is no line at all: a provider that never counts adds no noise.
  tally.add(null);
  expect(tally.line()).toBeNull();
  tally.add({ input: 46_800, output: 8_600 });
  tally.add({ input: 1_000, output: 200 });
  expect(tally.line()).toBe(
    "用量：3 次请求，输入 47,800 Token，输出 8,800 Token，其中 1 次没报用量",
  );
});
