import { expect, test } from "bun:test";
import type { ProviderSlot } from "@verbatim/contract";
import { VENDORS } from "@verbatim/core";
import { chosenSpeechTags, nextSpeechSlot, speechTags, typedSpeechTags } from "./speechCatalog";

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

test("on the form the time tag follows the model typed, not the vendor's starting one", () => {
  const vendor = (id: string) => {
    const found = VENDORS.find((v) => v.id === id);
    if (!found) throw new Error(`no vendor ${id}`);
    return found;
  };
  const tags = (id: string, model: string) => {
    const v = vendor(id);
    return words(chosenSpeechTags(v, { provider: v.provider, baseUrl: v.baseUrl, model }));
  };
  expect(tags("openai", "whisper-1")).toEqual(["分句时间", "未实测"]);
  expect(tags("openai", "gpt-4o-transcribe")).toEqual(["大致时间", "未实测"]);
  expect(tags("groq", "whisper-large-v3")).toEqual(["很快", "分句时间", "未实测"]);
  expect(tags("groq", "distil-whisper-large-v3-en")).toEqual(["很快", "大致时间", "未实测"]);
  // The vendors with their own APIs keep their own timing whatever the model is called.
  expect(tags("dashscope", "paraformer-v2")).toEqual(["推荐", "逐字时间", "能分说话人"]);
  expect(tags("elevenlabs", "scribe_v2")).toEqual(["逐字时间", "未实测"]);

  // An address typed by hand is judged by that address.
  const typed = (baseUrl: string | null, model: string) =>
    words(chosenSpeechTags(null, { provider: "openai_compatible", baseUrl, model }));
  expect(typed("https://api.openai.com/v1/", "whisper-1")).toEqual([
    "分句时间",
    "未实测",
    "自己填地址",
  ]);
  expect(typed("https://gateway.example.com/v1", "whisper-1")).toEqual([
    "大致时间",
    "未实测",
    "自己填地址",
  ]);
  expect(typed(null, "whisper-1")).toEqual(["大致时间", "未实测", "自己填地址"]);
});

test("a vendor shows three tags at most: the mark, timing and 未实测 stay, notes go first", () => {
  const lead = { text: "已是先用" };
  expect(
    words(
      speechTags(
        { timing: "word", speakers: true, tested: true, region: "cn", notes: ["推荐"] },
        lead,
      ),
    ),
  ).toEqual(["已是先用", "逐字时间", "能分说话人"]);
  expect(
    words(
      speechTags(
        { timing: "sentence", speakers: false, tested: false, region: "intl", notes: ["很快"] },
        lead,
      ),
    ),
  ).toEqual(["已是先用", "分句时间", "未实测"]);
  // With four of its own, the vendor's note is the one left out.
  expect(
    words(
      speechTags({ timing: "word", speakers: true, tested: false, region: "cn", notes: ["推荐"] }),
    ),
  ).toEqual(["逐字时间", "能分说话人", "未实测"]);
  expect(words(typedSpeechTags(lead))).toEqual(["已是先用", "大致时间", "未实测"]);
  // 未实测 is only honest: it outlasts 能分说话人.
  expect(
    words(speechTags({ timing: "word", speakers: true, tested: false, region: "cn" }, lead)),
  ).toEqual(["已是先用", "逐字时间", "未实测"]);
});
