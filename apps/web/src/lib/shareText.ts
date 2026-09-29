// Share text from Chinese apps wraps the link in a title and instructions, e.g.
// "【标题】 https://b23.tv/abc 复制此链接，打开哔哩哔哩". The contract wants the bare URL.
const urlPattern = /https?:\/\/[^\s<>"'，。！？、；：（）【】《》「」]+/i;
const trailing = /[.,!?;:)\]}'"]+$/;

/** The first http(s) link in pasted text, or null. */
export function extractUrl(text: string): string | null {
  const match = urlPattern.exec(text)?.[0];
  if (!match) return null;
  const url = match.replace(trailing, "");
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}
