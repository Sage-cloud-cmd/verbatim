import type { Platform, Segment } from "@verbatim/contract";

/** `03:05`, or `1:02:03` from one hour on. */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * A link that opens the original video at `ms` where the platform supports it,
 * the plain source page where it does not, and null for uploads.
 */
export function timestampLink(
  platform: Platform,
  sourceUrl: string | null,
  ms: number,
): string | null {
  if (!sourceUrl) return null;
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (platform === "bilibili" || platform === "youtube") {
    const url = new URL(sourceUrl);
    url.searchParams.set("t", platform === "youtube" ? `${seconds}s` : String(seconds));
    return url.toString();
  }
  return sourceUrl;
}

export type Paragraph = {
  firstIndex: number;
  startMs: number;
  endMs: number;
  text: string;
  /** Who is speaking throughout, when speakers were told apart. */
  speaker?: number;
};

/** `说话人 1` for speaker 0: how a speaker number is shown to people and to models. */
export function speakerLabel(speaker: number): string {
  return `说话人 ${speaker + 1}`;
}

/** Chinese / full-width punctuation: a line ending in one reads on without a space. */
const CJK_PUNCTUATION =
  /[\u2014\u2018\u2019\u201c\u201d\u2026\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]$/;

/** Subtitle lines often carry no punctuation; a space keeps them from running into one another. */
function joinText(left: string, right: string): string {
  if (left === "") return right;
  return CJK_PUNCTUATION.test(left) ? `${left}${right}` : `${left} ${right}`;
}

/**
 * Groups segments into reading paragraphs: a new paragraph starts when someone else speaks, after
 * a pause of more than `gapMs`, or once the current one reaches `targetMs` or `targetChars`; none
 * grows past `maxMs`.
 */
export function groupParagraphs(
  segments: readonly Segment[],
  { gapMs = 6_000, targetMs = 45_000, targetChars = 320, maxMs = 95_000 } = {},
): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let current: Paragraph | null = null;
  for (const segment of segments) {
    const text = segment.text.trim();
    if (text === "") continue;
    const startNew =
      current === null ||
      segment.speaker !== current.speaker ||
      segment.startMs - current.endMs > gapMs ||
      current.endMs - current.startMs >= targetMs ||
      current.text.length >= targetChars ||
      segment.endMs - current.startMs > maxMs;
    if (startNew || current === null) {
      current = { firstIndex: segment.index, startMs: segment.startMs, endMs: segment.endMs, text };
      if (segment.speaker !== undefined) current.speaker = segment.speaker;
      paragraphs.push(current);
    } else {
      current.endMs = Math.max(current.endMs, segment.endMs);
      current.text = joinText(current.text, text);
    }
  }
  return paragraphs;
}

/** Index of the paragraph playing at `ms`: the last one that starts at or before it; -1 before the first. */
export function paragraphAt(paragraphs: readonly Pick<Paragraph, "startMs">[], ms: number): number {
  let lo = 0;
  let hi = paragraphs.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((paragraphs[mid]?.startMs ?? 0) <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}
