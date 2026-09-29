/** `[03:05]` or `[1:02:03]` as written in notes. */
export const bracketedTimestamp = /\[((?:\d{1,2}:)?\d{1,2}:\d{2})\]/g;

/** "03:05" → 185000, "1:02:03" → 3723000; null for anything else. */
export function parseTimestamp(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d{1,2}$/.test(p))) return null;
  const [a = 0, b = 0, c] = parts.map(Number);
  const seconds = c === undefined ? a * 60 + b : a * 3600 + b * 60 + c;
  return seconds * 1000;
}
