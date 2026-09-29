import type { SegmentInput } from "@verbatim/contract";

/** The contract's ceiling for one import. */
export const MAX_SEGMENTS = 20_000;
const MAX_TEXT = 5_000;
const LAST_SEGMENT_MS = 4_000;

export type RawCue = { startMs: number; endMs?: number | null; text: string };

export function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Turns caption cues into contract segments: drops empty or out-of-range cues, sorts by start,
 * caps the count, and gives every cue an end (the next cue's start when missing, since players
 * show a caption until the next one appears).
 */
export function finishSegments(cues: readonly RawCue[]): SegmentInput[] {
  const clean = cues
    .filter((cue) => Number.isFinite(cue.startMs) && cue.startMs >= 0)
    .map((cue) => ({
      startMs: Math.round(cue.startMs),
      endMs: cue.endMs,
      text: collapse(cue.text).slice(0, MAX_TEXT),
    }))
    .filter((cue) => cue.text !== "")
    .sort((a, b) => a.startMs - b.startMs)
    .slice(0, MAX_SEGMENTS);
  return clean.map((cue, index) => {
    const next = clean[index + 1];
    const given =
      typeof cue.endMs === "number" && Number.isFinite(cue.endMs) ? Math.round(cue.endMs) : null;
    const endMs =
      given !== null && given > cue.startMs
        ? given
        : next && next.startMs > cue.startMs
          ? next.startMs
          : cue.startMs + LAST_SEGMENT_MS;
    return { startMs: cue.startMs, endMs, text: cue.text };
  });
}

/** A title the contract accepts (1–200 characters after trimming), or the fallback. */
export function cleanTitle(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? collapse(value) : "";
  return (text || fallback).slice(0, 200);
}

/** The page's own duration fields are loosely typed; keep only a sane positive number. */
export function positiveMs(value: unknown, unitMs: number): number | undefined {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  return Math.round(amount * unitMs);
}
