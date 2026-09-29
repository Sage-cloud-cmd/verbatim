import type { SegmentInput } from "@verbatim/contract";

const LAST_SEGMENT_MS = 4_000;

/**
 * Cleans captions or ASR output before they are stored: sorted by start, blank lines dropped,
 * whitespace collapsed. An end that is missing or not after its start becomes the next later
 * start, or start + 4 s for the last line.
 */
export function normalizeSegments(segments: readonly SegmentInput[]): SegmentInput[] {
  const cleaned = segments
    .map((s) => ({ ...s, text: s.text.replace(/\s+/g, " ").trim() }))
    .filter((s) => s.text !== "" && Number.isFinite(s.startMs) && s.startMs >= 0)
    .sort((a, b) => a.startMs - b.startMs);
  return cleaned.map((segment, i) => {
    if (Number.isFinite(segment.endMs) && segment.endMs > segment.startMs) return segment;
    const next = cleaned.slice(i + 1).find((s) => s.startMs > segment.startMs);
    return { ...segment, endMs: next ? next.startMs : segment.startMs + LAST_SEGMENT_MS };
  });
}
