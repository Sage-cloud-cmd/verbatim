import { describe, expect, test } from "bun:test";
import { wordsFromResponse } from "./dashscope";
import { sentencesFromWords, splitTimedText, type Word } from "./sentences";

describe("splitTimedText", () => {
  test("splits at Chinese and ASCII sentence punctuation", () => {
    const texts = splitTimedText("你好，世界。Hi there! Is it ok? 好；再见", 0, 10_000).map(
      (s) => s.text,
    );
    expect(texts).toEqual(["你好，", "世界。", "Hi there!", "Is it ok?", "好；", "再见"]);
  });

  test("a dot before a lower-case letter or digit is not a sentence end", () => {
    const texts = splitTimedText("Version 1.2 of node.js is out. Next topic.", 0, 10_000).map(
      (s) => s.text,
    );
    expect(texts).toEqual(["Version 1.2 of node.js is out.", "Next topic."]);
  });

  test("shares the chunk's time by non-whitespace characters, ending exactly at the chunk end", () => {
    // weights: "ab，" = 3, "c d e f。" = 5 (spaces do not count)
    expect(splitTimedText("ab，c d e f。", 2_000, 10_000)).toEqual([
      { startMs: 2_000, endMs: 5_000, text: "ab，" },
      { startMs: 5_000, endMs: 10_000, text: "c d e f。" },
    ]);
  });

  test("empty text yields nothing", () => {
    expect(splitTimedText("   ", 0, 20_000)).toEqual([]);
  });
});

const word = (startMs: number, endMs: number, text: string, punctuation = ""): Word => ({
  startMs,
  endMs,
  text,
  punctuation,
});

describe("sentencesFromWords", () => {
  test("joins words up to punctuation into timed sentences", () => {
    const words = [
      word(0, 300, "今天"),
      word(300, 600, "天气", "，"),
      word(700, 900, "很好", "。"),
      word(1_000, 1_400, "走吧"),
    ];
    expect(sentencesFromWords(words)).toEqual([
      { startMs: 0, endMs: 600, text: "今天天气，" },
      { startMs: 700, endMs: 900, text: "很好。" },
      { startMs: 1_000, endMs: 1_400, text: "走吧" },
    ]);
  });

  test("a zero-length sentence waits for the next words instead of being dropped", () => {
    const words = [word(500, 500, "嗯", "，"), word(500, 900, "对", "。")];
    expect(sentencesFromWords(words)).toEqual([{ startMs: 500, endMs: 900, text: "嗯，对。" }]);
  });

  test("a zero-length tail joins the sentence before it", () => {
    const words = [word(0, 1_000, "好的", "。"), word(1_000, 1_000, "嗯", "。")];
    expect(sentencesFromWords(words)).toEqual([{ startMs: 0, endMs: 1_000, text: "好的。嗯。" }]);
  });

  test("words without speakers give sentences without a speaker field", () => {
    const words = [word(0, 300, "你好"), word(300, 600, "世界", "。")];
    expect(sentencesFromWords(words)).toStrictEqual([
      { startMs: 0, endMs: 600, text: "你好世界。" },
    ]);
  });

  test("a change of speaker ends the sentence; each sentence carries its speaker", () => {
    const said = (speaker: number, w: Word): Word => ({ ...w, speaker });
    const words = [
      said(0, word(0, 300, "你")),
      said(0, word(300, 600, "好")),
      said(1, word(700, 900, "是")),
      said(1, word(900, 1_200, "的", "。")),
      said(0, word(1_200, 1_200, "嗯")),
    ];
    expect(sentencesFromWords(words)).toStrictEqual([
      { startMs: 0, endMs: 600, text: "你好", speaker: 0 },
      { startMs: 700, endMs: 1_200, text: "是的。", speaker: 1 },
      // A zero-length tail from someone else stays theirs.
      { startMs: 1_200, endMs: 1_200, text: "嗯", speaker: 0 },
    ]);
  });
});

describe("wordsFromResponse", () => {
  const payload = (words: unknown[], text = "x") => ({ output: { text, sentence: { words } } });
  const w = (begin: number, end: number, text = "字", punctuation = "") => ({
    begin_time: begin,
    end_time: end,
    text,
    punctuation,
  });
  const chunk = { startMs: 60_000, endMs: 70_000 };

  test("moves word times to the chunk's offset", () => {
    const words = wordsFromResponse(payload([w(0, 400), w(400, 900, "好", "。")]), chunk);
    expect(words.map((x) => [x.startMs, x.endMs])).toEqual([
      [60_000, 60_400],
      [60_400, 60_900],
    ]);
  });

  test("clamps ends up to 0.5 s past the chunk to the chunk end", () => {
    const words = wordsFromResponse(payload([w(9_800, 10_400)]), chunk);
    expect(words.map((x) => [x.startMs, x.endMs])).toEqual([[69_800, 70_000]]);
  });

  test("a word that starts up to 0.5 s before the one ahead of it ends starts where that one ends", () => {
    // Boundaries waver: 100 ms into the word before, and one that lies inside it altogether.
    const words = wordsFromResponse(
      payload([w(0, 500), w(400, 800), w(1_000, 2_000), w(1_600, 1_900), w(1_950, 2_400)]),
      chunk,
    );
    expect(words.map((x) => [x.startMs, x.endMs])).toEqual([
      [60_000, 60_500],
      [60_500, 60_800],
      [61_000, 62_000],
      [62_000, 62_000],
      [62_000, 62_400],
    ]);
  });

  // Which check failed reaches the job's detail and the log: it is how a provider that changed
  // its answers is told apart from one that refuses the audio.
  test.each([
    ["an end more than 0.5 s past the chunk", [w(9_800, 10_600)], "词结束超出本段"],
    [
      "a word starting more than 0.5 s before the previous one ended",
      [w(0, 1_500), w(900, 1_800)],
      "词开始早于上一个词结束",
    ],
    ["an end before its start", [w(500, 400)], "词结束早于开始"],
    ["a non-numeric time", [{ ...w(0, 1), begin_time: "0" }], "词时间不是数字"],
  ])("rejects %s, saying so", (_, words, why) => {
    expect(() => wordsFromResponse(payload(words), chunk)).toThrow(
      expect.objectContaining({ problem: { kind: "invalid", why } }),
    );
  });

  test("no words and no text is a chunk nobody speaks in; text without words is a broken response", () => {
    // Ten seconds of sound all the same: music is not speech.
    expect(wordsFromResponse(payload([], ""), chunk)).toEqual([]);
    expect(wordsFromResponse(payload([], " \n"), chunk)).toEqual([]);
    expect(() => wordsFromResponse(payload([], "有字"), chunk)).toThrow();
  });
});
