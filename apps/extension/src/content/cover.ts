/**
 * The page's own cover image, for the server to keep a copy of: the share image (`og:image`),
 * else the playing video's poster. Only an http(s) address under 4 000 characters (what the
 * import accepts), made https; nothing when the page has none.
 */
export function pageCover(doc: Document = document, base = doc.baseURI): string | undefined {
  const candidates = [
    doc.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content,
    doc.querySelector<HTMLMetaElement>('meta[name="og:image"]')?.content,
    doc.querySelector("video")?.poster,
  ];
  for (const raw of candidates) {
    const cover = httpsAddress(raw, base);
    if (cover) return cover;
  }
  return undefined;
}

/** `raw` as an absolute https address (`//x` and `http://x` upgraded), or undefined. */
export function httpsAddress(raw: unknown, base: string): string | undefined {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    const url = new URL(raw.trim(), base);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    url.protocol = "https:";
    const text = url.toString();
    return text.length <= 4_000 ? text : undefined;
  } catch {
    return undefined;
  }
}
