/**
 * Which supported video page a tab shows, and its canonical address — the `pageUrl` the server
 * derives platform and dedupe key from. Anything that is not a single video's page is null.
 */
export type VideoPage =
  | { platform: "youtube"; pageUrl: string; videoId: string }
  | { platform: "bilibili"; pageUrl: string; bvid: string | null; aid: number | null; p: number }
  | { platform: "douyin"; pageUrl: string; videoId: string }
  | { platform: "xiaoe"; pageUrl: string; videoId: string };

function parse(value: string | undefined | null): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || (url.port && url.port !== "443")) return null;
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function recognizePage(value: string | undefined | null): VideoPage | null {
  const url = parse(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();

  if (["www.youtube.com", "m.youtube.com", "youtube.com"].includes(host)) {
    const id = url.pathname === "/watch" ? (url.searchParams.get("v") ?? "") : "";
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
    return { platform: "youtube", videoId: id, pageUrl: `https://www.youtube.com/watch?v=${id}` };
  }

  if (["www.bilibili.com", "m.bilibili.com", "bilibili.com"].includes(host)) {
    const match = /^\/video\/(?:(BV[0-9A-Za-z]{10})|av(\d{1,15}))\/?$/i.exec(url.pathname);
    const rawPage = url.searchParams.get("p") ?? "1";
    const p = Number(rawPage);
    if (!match || !/^\d{1,5}$/.test(rawPage) || p < 1) return null;
    const bvid = match[1] ? `BV${match[1].slice(2)}` : null;
    const aid = match[2] ? Number(match[2]) : null;
    const id = bvid ?? `av${aid}`;
    return {
      platform: "bilibili",
      bvid,
      aid,
      p,
      pageUrl: `https://www.bilibili.com/video/${id}${p > 1 ? `?p=${p}` : ""}`,
    };
  }

  if (["www.douyin.com", "m.douyin.com", "douyin.com"].includes(host)) {
    // A video opened from a feed or profile keeps the list page and names the video in `modal_id`.
    const fromPath = /^\/video\/(\d{8,32})\/?$/.exec(url.pathname)?.[1];
    const fromModal = url.searchParams.get("modal_id") ?? "";
    const id = fromPath ?? (/^\d{8,32}$/.test(fromModal) ? fromModal : null);
    if (!id) return null;
    return { platform: "douyin", videoId: id, pageUrl: `https://www.douyin.com/video/${id}` };
  }

  if (/^[a-z0-9-]+\.h5\.xet\.pomoho\.com$/.test(host)) {
    const id = /^\/p\/course\/video\/(v_[0-9A-Za-z_-]{6,80})\/?$/.exec(url.pathname)?.[1];
    if (!id) return null;
    return { platform: "xiaoe", videoId: id, pageUrl: `https://${host}/p/course/video/${id}` };
  }

  return null;
}

export const platformNames = {
  youtube: "YouTube",
  bilibili: "B 站",
  douyin: "抖音",
  xiaoe: "小鹅通",
} as const satisfies Record<VideoPage["platform"], string>;
