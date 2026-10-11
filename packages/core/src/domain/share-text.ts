// Share text from Chinese apps wraps the link in a title and instructions, e.g.
// "【标题】 https://b23.tv/abc 复制此链接，打开哔哩哔哩". Submitting wants the bare URL, so the web
// composer, the phone share target and MCP's transcribe_video all take it out the same way.

// What ends a link in pasted text: a space, brackets and quotes, and everything Chinese: its
// punctuation (，。！？、；：（）【】《》「」), its characters and kana. Share text often runs on
// from the link with no space at all ("https://b23.tv/abc复制此链接").
const END = String.raw`\s<>"'　-鿿＀-￯`;

// The first thing in the text that is a link, three ways of writing one:
//   1. with its scheme;
//   2. without it, for the hosts people copy that way from the address bar or a share sheet;
//   3. a bare Bilibili video number.
const linkPattern = new RegExp(
  [
    String.raw`(https?:\/\/[^${END}]+)`,
    String.raw`((?<![\w.\/-])(?:(?:www\.)?bilibili\.com|b23\.tv|v\.douyin\.com)\/[^${END}]*)`,
    "((?<![A-Za-z0-9])BV[0-9A-Za-z]{10}(?![A-Za-z0-9]))",
  ].join("|"),
  "i",
);
const trailing = /[.,!?;:)\]}'"]+$/;

/** The first link in pasted text, or null. */
export function extractUrl(text: string): string | null {
  const found = linkPattern.exec(text);
  if (!found) return null;
  const [, withScheme, withoutScheme, videoNumber] = found;
  const link = withScheme
    ? withScheme
    : withoutScheme
      ? `https://${withoutScheme}`
      : `https://www.bilibili.com/video/BV${(videoNumber ?? "").slice(2)}`;
  try {
    return new URL(link.replace(trailing, "")).href;
  } catch {
    return null;
  }
}
