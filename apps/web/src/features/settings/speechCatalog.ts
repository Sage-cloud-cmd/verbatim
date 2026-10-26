import type { ProviderKind, ProviderSlot } from "@verbatim/contract";
import { type SpeechTraits, speechTiming, TYPED_SPEECH, type Vendor } from "@verbatim/core";

/** One small label on a vendor in the catalog; `warn` for what a person should know first. */
export type CatalogTag = { text: string; tone?: "warn" };

const timingTag: Record<SpeechTraits["timing"], string> = {
  word: "逐字时间",
  sentence: "分句时间",
  estimated: "大致时间",
};

/**
 * What the catalog says a speech vendor gives, in the words people choose by: the vendor's own
 * notes (推荐, 快、便宜) first, then how the times next to each sentence come about, whether it
 * tells speakers apart, and 未实测 while this site has not transcribed with it.
 */
export function speechTags(traits: SpeechTraits): CatalogTag[] {
  return [
    ...(traits.notes ?? []).map((text) => ({ text })),
    { text: timingTag[traits.timing] },
    ...(traits.speakers ? [{ text: "能分说话人" }] : []),
    ...(traits.tested ? [] : [{ text: "未实测", tone: "warn" as const }]),
  ];
}

/** The catalog's last row for speech: any OpenAI-style address, typed by the person. */
export const typedSpeechTags = (): CatalogTag[] => [
  ...speechTags(TYPED_SPEECH),
  { text: "自己填地址" },
];

/**
 * The tags on the form, for the vendor chosen and the model typed there: the time next to each
 * sentence depends on the model (OpenAI times sentences with whisper-1, not with its gpt-4o
 * transcribers), so it follows `setting.model` rather than the vendor's starting model. `vendor`
 * null: an address the person typed, `setting.baseUrl` being that address.
 */
export function chosenSpeechTags(
  vendor: Vendor | null,
  setting: { provider: ProviderKind; baseUrl: string | null; model: string },
): CatalogTag[] {
  const tags = speechTags({ ...(vendor?.speech ?? TYPED_SPEECH), timing: speechTiming(setting) });
  return vendor ? tags : [...tags, { text: "自己填地址" }];
}

type SpeechSlot = Extract<ProviderSlot, "asr_primary" | "asr_backup">;

/**
 * Where 再加一家 puts the next speech service: 先用 while it is empty (also when only an old 兜底
 * is stored), else 兜底; null when both are taken and there is nothing to add.
 */
export function nextSpeechSlot(stored: readonly { slot: ProviderSlot }[]): SpeechSlot | null {
  const has = (slot: SpeechSlot) => stored.some((s) => s.slot === slot);
  if (!has("asr_primary")) return "asr_primary";
  if (!has("asr_backup")) return "asr_backup";
  return null;
}
