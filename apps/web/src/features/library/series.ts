// A Bilibili video of several parts (分 P), as the composer offers it after one part went in:
// how many parts there are, how many are still to add, and what adding them came to. Pure, so
// it can be tested.
import {
  type BilibiliPart,
  type BilibiliParts,
  type BilibiliPartsImport,
  LibraryCategory,
  type VideoSummary,
} from "@verbatim/contract";

/** A Bilibili video's own page (`/video/BV…`): the only kind that has parts to list. */
export function isBilibiliVideo(video: Pick<VideoSummary, "platform" | "sourceUrl">): boolean {
  if (video.platform !== "bilibili" || video.sourceUrl === null) return false;
  try {
    const url = new URL(video.sourceUrl);
    const host = url.hostname.toLowerCase();
    return (
      (host === "bilibili.com" || host.endsWith(".bilibili.com")) &&
      /^\/video\/BV[0-9A-Za-z]+\/?$/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

/** The part that just went in: its video, and whether it was in the library before. */
export type Added = { id: string; reused: boolean };

/** Not in the library, or in it with a failed transcript: what 「也加上」 hands over. */
const toAdd = (part: BilibiliPart) =>
  part.video === null || part.video.transcript.state === "failed";

/** How many parts are still to add (the one just added is in the library, queued). */
export function partsToAdd(parts: readonly BilibiliPart[]): number {
  return parts.filter(toAdd).length;
}

export type Offer = {
  total: number;
  /** Which part went in (`?p=`), when the list knows it. */
  at: number | null;
  reused: boolean;
  /** The parts 「其余 N 节也加上」 adds. */
  rest: number;
};

/** What to offer after one part went in; null for a video of one part or one already complete. */
export function seriesOffer(list: BilibiliParts, added: Added): Offer | null {
  if (list.parts.length <= 1) return null;
  const rest = partsToAdd(list.parts);
  if (rest === 0) return null;
  const at = list.parts.find((part) => part.video?.id === added.id)?.p ?? null;
  return { total: list.parts.length, at, reused: added.reused, rest };
}

export function offerText(offer: Offer): string {
  const total = `这个视频共 ${offer.total} 节`;
  if (offer.at === null) return total;
  return offer.reused ? `第 ${offer.at} 节原来就有。${total}` : `已加入第 ${offer.at} 节。${total}`;
}

export const restLabel = (rest: number) => `其余 ${rest} 节也加上`;

export type Outcome = {
  text: string;
  /** Parts still to add, when the button stays (the queue was full); null when it goes. */
  rest: number | null;
};

/** What 「也加上」 came to. The part just added does not count as one that 「原来就有」. */
export function importOutcome(result: BilibiliPartsImport, added: Added): Outcome {
  const justAdded = !added.reused && result.parts.some((part) => part.video?.id === added.id);
  const existing = Math.max(0, result.existing - (justAdded ? 1 : 0));
  if (result.limitReached) {
    const rest = partsToAdd(result.parts);
    const text =
      result.queued > 0
        ? `排队满了，已加入 ${result.queued} 节；前面转完再点一次`
        : "排队满了，前面转完再点一次";
    return { text, rest: rest > 0 ? rest : null };
  }
  if (result.queued === 0) return { text: "都已在库里", rest: null };
  const text =
    existing > 0
      ? `已加入 ${result.queued} 节，${existing} 节原来就有`
      : `已加入 ${result.queued} 节`;
  return { text, rest: null };
}

/** The library category the parts share (`tag`, with or without its `#`); null when none. */
export function seriesCategory(tag: string | null): LibraryCategory | null {
  if (tag === null || tag.trim() === "") return null;
  const parsed = LibraryCategory.safeParse(tag.startsWith("#") ? tag : `#${tag}`);
  return parsed.success ? parsed.data : null;
}
