import { XIAOE_APP_ID, xiaoeLessonUrl, xiaoeLiveUrl } from "@verbatim/core";

/**
 * Which supported video page a tab shows, and its canonical address — the `pageUrl` the server
 * derives platform and dedupe key from. Anything that is not a single video's page is null.
 *
 * 小鹅通: a lesson is known by its shop's 手机版 page (core's `xiaoeLessonUrl`; a live lesson's,
 * `l_…`, by `xiaoeLiveUrl`), whichever of the shop's domains it is watched on, so the shop id must
 * be known: the first label of an official 小鹅通 domain, or — for a shop on its own domain — what
 * `XiaoeShopLookup` says.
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

/**
 * A shop on its own domain (`study.caomaoweilai.com`): that domain's shop id, which the extension
 * learned when the person turned Verbatim on for the site; null for any other domain.
 */
export type XiaoeShopLookup = (host: string) => string | null;

/** 小鹅通's own domains, under which each shop has subdomains named by its id (`app…`). */
const XIAOE_SUFFIXES = [
  ".xiaoe-tech.com",
  ".xiaoeknow.com",
  ".xiaoecloud.com",
  ".xet.pomoho.com",
  ".xet.citv.cn",
  ".xet-pc.citv.cn",
];

/** One of 小鹅通's own domains, where the manifest already runs the platform script. */
export function isXiaoeOfficialHost(host: string): boolean {
  return XIAOE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * The shop a page on `host` belongs to: the first label of an official domain when it is a shop
 * id (`appezrn4igg1968.pc.xiaoe-tech.com`; not `study.xiaoe-tech.com`), else what `shop` knows.
 */
function xiaoeAppId(host: string, shop: XiaoeShopLookup | undefined): string | null {
  if (isXiaoeOfficialHost(host)) {
    const first = host.split(".")[0] ?? "";
    return XIAOE_APP_ID.test(first) ? first : null;
  }
  const id = shop?.(host) ?? null;
  return id !== null && XIAOE_APP_ID.test(id) ? id : null;
}

/** A lesson: `/p/t_pc/course_pc_detail/video/<id>` (电脑版) or `/p/course/video/<id>` (手机版). */
const XIAOE_LESSON = /^\/p\/(?:t_pc\/course_pc_detail|course)\/video\/([^/]+)\/?$/;
/**
 * A live lesson: `/p/t_pc/live_pc/pc/<id>` (电脑版, seen on a real shop), `/p/course/alive/<id>`
 * and `/v2/course/alive/<id>` (手机版), `/p/t_pc/course_pc_detail/alive/<id>` (电脑版 from a course).
 */
const XIAOE_LIVE =
  /^\/(?:p\/t_pc\/live_pc\/pc|p\/course\/alive|v2\/course\/alive|p\/t_pc\/course_pc_detail\/alive)\/([^/]+)\/?$/;
/** A course: a 专栏 (`p_…`) or a 课程 (`course_…`, shown as `camp_pro` or `course`). */
const XIAOE_COURSE = /^\/p\/t_pc\/course_pc_detail\/(column|camp_pro|course)\/([^/]+)\/?$/;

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

export function recognizePage(
  value: string | undefined | null,
  xiaoeShop?: XiaoeShopLookup,
): VideoPage | null {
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

  const appId = xiaoeAppId(host, xiaoeShop);
  if (appId !== null) {
    // Null unless `id` is a video (or live) lesson's: core checks both ids.
    const lesson = XIAOE_LESSON.exec(url.pathname)?.[1];
    const live = XIAOE_LIVE.exec(url.pathname)?.[1];
    const id = lesson ?? live ?? "";
    const pageUrl = lesson !== undefined ? xiaoeLessonUrl(appId, id) : xiaoeLiveUrl(appId, id);
    return pageUrl === null ? null : { platform: "xiaoe", videoId: id, pageUrl };
  }

  return null;
}

/** A 小鹅通 course page: what its lessons are listed by, and the shop it belongs to. */
export type XiaoeCoursePage = {
  /** `column`: a 专栏 (`p_…`); `course`: a 课程 with chapters (`course_…`). */
  kind: "column" | "course";
  courseId: string;
  appId: string;
  host: string;
};

/** The 小鹅通 course page a tab shows (电脑版), on an official domain or a known shop's own. */
export function xiaoeCoursePage(
  value: string | undefined | null,
  xiaoeShop?: XiaoeShopLookup,
): XiaoeCoursePage | null {
  const url = parse(value);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const appId = xiaoeAppId(host, xiaoeShop);
  const match = XIAOE_COURSE.exec(url.pathname);
  if (appId === null || !match?.[1] || !match[2]) return null;
  const kind = match[1] === "column" ? "column" : "course";
  const id = match[2];
  const valid =
    kind === "column"
      ? /^p_[0-9A-Za-z_-]{6,80}$/.test(id)
      : /^course_[0-9A-Za-z_-]{6,80}$/.test(id);
  return valid ? { kind, courseId: id, appId, host } : null;
}

/** 小鹅通's 圈子 (community) pages, apart from any shop. */
export const XIAOE_COMMUNITY_HOST = "quanzi.xiaoe-tech.com";
/** A 圈子's id, the first part of its pages' path: `c_66027719387ce_Ns54h47k5757`. */
export const XIAOE_COMMUNITY_ID = /^c_[0-9A-Za-z_-]{6,80}$/;

/** A 小鹅通 圈子 page: its id, and the shop it belongs to (the `app_id` in its address). */
export type XiaoeCommunityPage = { kind: "community"; communityId: string; appId: string };

/**
 * The 圈子 a tab shows (`quanzi.xiaoe-tech.com/<c_…>/…?app_id=<shop>`): the panel lists the 课程
 * (`course_…`) it holds. Null without a valid shop id in the address: the 圈子's requests need it.
 */
export function xiaoeCommunityPage(value: string | undefined | null): XiaoeCommunityPage | null {
  const url = parse(value);
  if (!url || url.hostname.toLowerCase() !== XIAOE_COMMUNITY_HOST) return null;
  const communityId = url.pathname.split("/")[1] ?? "";
  const appId = url.searchParams.get("app_id") ?? "";
  if (!XIAOE_COMMUNITY_ID.test(communityId) || !XIAOE_APP_ID.test(appId)) return null;
  return { kind: "community", communityId, appId };
}

/**
 * Addresses on a supported site that play one video (or lesson) the extension cannot take: paid
 * Bilibili courses, a Douyin image post or its recommendation feed, a 小鹅通 audio lesson… The
 * person is looking at a video there, so "open a video page" would be the wrong thing to say.
 */
const PLAYS_A_VIDEO: [
  VideoPage["platform"],
  (host: string, xiaoeShop: XiaoeShopLookup | undefined) => boolean,
  RegExp,
][] = [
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
  [
    "xiaoe",
    (host, xiaoeShop) => xiaoeAppId(host, xiaoeShop) !== null,
    // Live lessons are taken (`XIAOE_LIVE`), except on the old `/v1/` pages.
    /^\/(?:p\/course\/(?:video|audio)\/|v1\/course\/(?:video|audio|alive)\/|p\/t_pc\/course_pc_detail\/(?:video|audio|image_text)\/)/,
  ],
];

/** The site of a page that plays a video Verbatim cannot take yet; null for every other page. */
export function unsupportedPage(
  value: string | undefined | null,
  xiaoeShop?: XiaoeShopLookup,
): VideoPage["platform"] | null {
  const url = parse(value);
  if (!url || recognizePage(value, xiaoeShop)) return null;
  const host = url.hostname.toLowerCase();
  for (const [platform, onSite, path] of PLAYS_A_VIDEO) {
    if (onSite(host, xiaoeShop) && path.test(url.pathname)) return platform;
  }
  return null;
}

export const platformNames = {
  youtube: "YouTube",
  bilibili: "B 站",
  douyin: "抖音",
  xiaoe: "小鹅通",
} as const satisfies Record<VideoPage["platform"], string>;
