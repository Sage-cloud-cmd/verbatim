// What was shared into Verbatim (/share?text=…&url=…&title=…, from Android's share sheet once the
// site is installed, or a shortcut), and whether the server can fetch it at all.
import { extractUrl } from "../../lib/shareText";
import type { PhoneOnly } from "./mobileGuide";

export type Shared = { url: string | null; title: string | null };

/** Share text often wraps the title in 【】: "【线性代数的本质-哔哩哔哩】 https://b23.tv/…". */
const bracketed = /【([^】]{1,200})】/;
/** The site's name that Bilibili appends to its titles. */
const siteSuffix = /\s*[-_]\s*哔哩哔哩.*$/;

/** The link (the `url` field first, then the text, then the title) and something to call it. */
export function readShare(params: URLSearchParams): Shared {
  const field = (name: string) => params.get(name)?.trim() || null;
  const text = field("text");
  const title = field("title");
  const url =
    extractUrl(field("url") ?? "") ?? extractUrl(text ?? "") ?? extractUrl(title ?? "") ?? null;
  const fromText = text ? bracketed.exec(text)?.[1]?.replace(siteSuffix, "").trim() || null : null;
  // A title that is only the link again says nothing.
  const named = title && extractUrl(title) === null ? title : null;
  return { url, title: named ?? fromText };
}

/** Host families of the platforms only the viewer's own browser or phone can get. */
const phoneOnlyHosts: [PhoneOnly, string[]][] = [
  ["douyin", ["douyin.com", "iesdouyin.com"]],
  ["youtube", ["youtube.com", "youtu.be"]],
  ["xiaoe", ["xiaoe-tech.com", "xiaoeknow.com", "pomoho.com", "xet.tech"]],
];

/** Douyin, 小鹅通 or YouTube: the server would refuse the link, so say what to do instead. */
export function phoneOnlySource(url: string): PhoneOnly | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
  const hit = phoneOnlyHosts.find(([, families]) =>
    families.some((family) => host === family || host.endsWith(`.${family}`)),
  );
  return hit?.[0] ?? null;
}
