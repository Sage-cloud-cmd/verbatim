/**
 * The trigram FTS index only matches runs of at least three characters; shorter queries scan
 * with LIKE instead. Length counts code points so three Chinese characters use the index.
 */
export function searchMode(query: string): "fts" | "like" {
  return [...query].length >= 3 ? "fts" : "like";
}

/** One FTS5 phrase: the whole query as a substring, with no FTS operators interpreted. */
export function ftsPhrase(query: string): string {
  return `"${query.replaceAll('"', '""')}"`;
}

/** A `LIKE ... ESCAPE '\'` pattern that matches `query` literally anywhere. */
export function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Up to `radius` characters either side of the first (case-insensitive) match, with ellipses. */
export function snippet(text: string, query: string, radius = 40): string {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return text.length > radius * 2 ? `${text.slice(0, radius * 2)}…` : text;
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + query.length + radius);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}
