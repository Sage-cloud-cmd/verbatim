import type { ProviderKind, ProviderSlot } from "@verbatim/contract";
import { type SpeechTraits, speechTiming, TYPED_SPEECH, type Vendor } from "@verbatim/core";

/** One small label on a vendor in the catalog; `warn` for what a person should know first. */
export type CatalogTag = { text: string; tone?: "warn" };

const timingTag: Record<SpeechTraits["timing"], string> = {
  word: "逐字时间",
  sentence: "分句时间",
  estimated: "大致时间",
};

/** The most tags a vendor shows: past that they stop being read. */
const MAX_TAGS = 3;

/** A tag and how much it matters: the lower `rank`, the later it is dropped. */
type Ranked = CatalogTag & { rank: number };

/**
 * At most `MAX_TAGS` of `tags`, in the order given, dropping the least needed first: a mark from
 * the caller (已是先用) and the timing stay, then 未实测 (it is only honest) and 自己填地址, then
 * 能分说话人, and the vendor's own notes (推荐) go first.
 */
function fewest(tags: Ranked[]): CatalogTag[] {
  const kept = new Set([...tags].sort((a, b) => a.rank - b.rank).slice(0, MAX_TAGS));
  return tags.filter((tag) => kept.has(tag)).map(({ rank: _rank, ...tag }) => tag);
}

function ranked(traits: SpeechTraits, lead?: CatalogTag, typed = false): Ranked[] {
  return [
    ...(lead ? [{ ...lead, rank: 0 }] : []),
    ...(traits.notes ?? []).map((text) => ({ text, rank: 5 })),
    { text: timingTag[traits.timing], rank: 1 },
    ...(traits.speakers ? [{ text: "能分说话人", rank: 4 }] : []),
    ...(traits.tested ? [] : [{ text: "未实测", tone: "warn" as const, rank: 2 }]),
    ...(typed ? [{ text: "自己填地址", rank: 3 }] : []),
  ];
}

/**
 * What the catalog says a speech vendor gives, in the words people choose by: the vendor's own
 * notes (推荐, 快、便宜) first, then how the times next to each sentence come about, whether it
 * tells speakers apart, and 未实测 while this site has not transcribed with it; `lead` before
 * them all. Three at most (`fewest`).
 */
export function speechTags(traits: SpeechTraits, lead?: CatalogTag): CatalogTag[] {
  return fewest(ranked(traits, lead));
}

/** The catalog's last row for speech: any OpenAI-style address, typed by the person. */
export const typedSpeechTags = (lead?: CatalogTag): CatalogTag[] =>
  fewest(ranked(TYPED_SPEECH, lead, true));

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
  const traits = { ...(vendor?.speech ?? TYPED_SPEECH), timing: speechTiming(setting) };
  return fewest(ranked(traits, undefined, vendor === null));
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
