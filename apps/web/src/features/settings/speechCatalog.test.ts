import { expect, test } from "bun:test";
import type { ProviderSlot } from "@verbatim/contract";
import { nextSpeechSlot, speechTags, typedSpeechTags } from "./speechCatalog";

const words = (tags: { text: string }[]) => tags.map((t) => t.text);

test("the catalog's tags say how a vendor's times come about, speakers, its notes, and 未实测", () => {
  expect(
    words(
      speechTags({ timing: "word", speakers: true, tested: true, region: "cn", notes: ["推荐"] }),
    ),
  ).toEqual(["推荐", "逐字时间", "能分说话人"]);
  expect(
    words(
      speechTags({
        timing: "estimated",
        speakers: false,
        tested: true,
        region: "cn",
        notes: ["快、便宜"],
      }),
    ),
  ).toEqual(["快、便宜", "大致时间"]);
  // Not yet used here with a real key: said, and in the warning tone.
  expect(
    speechTags({ timing: "sentence", speakers: false, tested: false, region: "intl" }),
  ).toEqual([{ text: "分句时间" }, { text: "未实测", tone: "warn" }]);
});

test("a typed address is listed as rough times, untested, and typed by the person", () => {
  expect(words(typedSpeechTags())).toEqual(["大致时间", "未实测", "自己填地址"]);
});

test("再加一家 fills 先用 first, also when only an old 兜底 is stored, then 兜底, then nothing", () => {
  const stored = (...slots: ProviderSlot[]) => slots.map((slot) => ({ slot }));
  expect(nextSpeechSlot(stored())).toBe("asr_primary");
  expect(nextSpeechSlot(stored("llm"))).toBe("asr_primary");
  expect(nextSpeechSlot(stored("asr_backup"))).toBe("asr_primary");
  expect(nextSpeechSlot(stored("asr_primary", "llm"))).toBe("asr_backup");
  expect(nextSpeechSlot(stored("asr_backup", "asr_primary"))).toBeNull();
});
