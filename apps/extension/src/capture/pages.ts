/**
 * Which supported video page a tab shows, and its canonical address — the `pageUrl` the server
 * derives platform and dedupe key from. Anything that is not a single video's page is null.
 *
 * Bilibili: `bvid` / `aid` name an ordinary video, whose subtitles the extension can read. Both
 * are null on a bangumi page (anime, films, series: `/bangumi/play/ep…`), which goes to the server
 * as a link.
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

const YOUTUBE_HOSTS = ["www.youtube.com", "m.youtube.com", "youtube.com"];
const BILIBILI_HOSTS = ["www.bilibili.com", "m.bilibili.com", "bilibili.com"];
const DOUYIN_HOSTS = ["www.douyin.com", "m.douyin.com", "douyin.com"];
const XIAOE_HOST = /^[a-z0-9-]+\.h5\.xet\.pomoho\.com$/;

/** Bilibili pages that play a video named in the query (`bvid=`): watch later, favourites, events. */
const BILIBILI_PLAYLIST = /^\/(?:list|festival)\//;

function bilibiliPage(url: URL): VideoPage | null {
  const bangumi = /^\/bangumi\/play\/(ep|ss)([1-9][0-9]{0,14})\/?$/i.exec(url.pathname);
  if (bangumi?.[1] && bangumi[2]) {
    const id = `${bangumi[1].toLowerCase()}${bangumi[2]}`;
    return {
      platform: "bilibili",
      bvid: null,
      aid: null,
      p: 1,
      pageUrl: `https://www.bilibili.com/bangumi/play/${id}`,
    };
  }
  const match = /^\/video\/(?:(BV[0-9A-Za-z]{10})|av(\d{1,15}))\/?$/i.exec(url.pathname);
  const listed = BILIBILI_PLAYLIST.test(url.pathname)
    ? /^BV[0-9A-Za-z]{10}$/i.exec(url.searchParams.get("bvid") ?? "")?.[0]
    : undefined;
  const rawBvid = match?.[1] ?? listed;
  const rawPage = url.searchParams.get("p") ?? "1";
  const p = Number(rawPage);
  if ((!match && !listed) || !/^\d{1,5}$/.test(rawPage) || p < 1) return null;
  const bvid = rawBvid ? `BV${rawBvid.slice(2)}` : null;
  const aid = match?.[2] ? Number(match[2]) : null;
  const id = bvid ?? `av${aid}`;
  return {
    platform: "bilibili",
    bvid,
    aid,
    p,
    pageUrl: `https://www.bilibili.com/video/${id}${p > 1 ? `?p=${p}` : ""}`,
  };
}

export function recognizePage(value: string | undefined | null): VideoPage | null {
  const url = parse(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();

  if (YOUTUBE_HOSTS.includes(host)) {
    // A short and a live stream are the same video as their watch page, and so is their address.
    const id =
      url.pathname === "/watch"
        ? (url.searchParams.get("v") ?? "")
        : (/^\/(?:shorts|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? "");
    if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
    return { platform: "youtube", videoId: id, pageUrl: `https://www.youtube.com/watch?v=${id}` };
  }

  if (BILIBILI_HOSTS.includes(host)) return bilibiliPage(url);

  if (DOUYIN_HOSTS.includes(host)) {
    // A video opened from a feed or profile keeps the list page and names the video in `modal_id`.
    const fromPath = /^\/video\/(\d{8,32})\/?$/.exec(url.pathname)?.[1];
    const fromModal = url.searchParams.get("modal_id") ?? "";
    const id = fromPath ?? (/^\d{8,32}$/.test(fromModal) ? fromModal : null);
    if (!id) return null;
    return { platform: "douyin", videoId: id, pageUrl: `https://www.douyin.com/video/${id}` };
  }

  if (XIAOE_HOST.test(host)) {
    const id = /^\/p\/course\/video\/(v_[0-9A-Za-z_-]{6,80})\/?$/.exec(url.pathname)?.[1];
    if (!id) return null;
    return { platform: "xiaoe", videoId: id, pageUrl: `https://${host}/p/course/video/${id}` };
  }

  return null;
}

/**
 * Addresses on a supported site that play one video (or lesson) the extension cannot take: paid
 * Bilibili courses, a Douyin image post or its recommendation feed, a 小鹅通 audio lesson… The
 * person is looking at a video there, so "open a video page" would be the wrong thing to say.
 */
const PLAYS_A_VIDEO: [VideoPage["platform"], (host: string) => boolean, RegExp][] = [
  [
    "bilibili",
    (host) => BILIBILI_HOSTS.includes(host),
    /^\/(?:video|bangumi\/play|cheese\/play|list|medialist\/play|festival)\//,
  ],
  [
    "youtube",
    (host) => YOUTUBE_HOSTS.includes(host),
    /^\/(?:watch$|shorts\/|live\/|embed\/|clip\/)/,
  ],
  ["douyin", (host) => DOUYIN_HOSTS.includes(host), /^\/(?:$|(?:video|note|lvdetail|vsdetail)\/)/],
  ["xiaoe", (host) => XIAOE_HOST.test(host), /^\/(?:p|v1)\/course\/(?:video|audio|alive)\//],
];

/** The site of a page that plays a video Verbatim cannot take yet; null for every other page. */
export function unsupportedPage(value: string | undefined | null): VideoPage["platform"] | null {
  const url = parse(value);
  if (!url || recognizePage(value)) return null;
  const host = url.hostname.toLowerCase();
  for (const [platform, onSite, path] of PLAYS_A_VIDEO) {
    if (onSite(host) && path.test(url.pathname)) return platform;
  }
  return null;
}

export const platformNames = {
  youtube: "YouTube",
  bilibili: "B 站",
  douyin: "抖音",
  xiaoe: "小鹅通",
} as const satisfies Record<VideoPage["platform"], string>;
