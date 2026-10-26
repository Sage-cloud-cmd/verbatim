import { JobFailure, type RecognizedSource } from "@verbatim/core";
import { HttpFailure } from "./failures";
import { MAX_REDIRECTS } from "./net/download";
import { Exchange, type Fetch } from "./net/http";
import { checkPublicUrl } from "./net/url-safety";

/** Extensions a public media link must end with. */
export const MEDIA_EXTENSIONS = new Set([
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  ".ogg",
  ".flac",
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".avi",
]);

const BILIBILI_HOSTS = new Set(["bilibili.com", "www.bilibili.com", "m.bilibili.com"]);
const B23_HOSTS = new Set(["b23.tv", "www.b23.tv"]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const DOUYIN_HOSTS = new Set(["douyin.com", "www.douyin.com", "m.douyin.com"]);
const DOUYIN_SHORT_HOST = "v.douyin.com";
/** Douyin's share pages: where v.douyin.com short links land, and what gets pasted as is. */
const IESDOUYIN_HOSTS = new Set(["iesdouyin.com", "www.iesdouyin.com"]);
const XUECHENG_VIDEO_HOST = "img.ixuecheng.cn";
/** 学丞 lesson MP4: `/upload/videos/<YYYY>/<MM>/<32 hex>.mp4`, optionally `_t` (a short suffix). */
export const XUECHENG_VIDEO_PATH =
  /^\/upload\/videos\/(\d{4})\/(\d{2})\/([0-9a-f]{32}(?:_[a-z0-9]{1,8})?)\.mp4$/i;
const XIAOE_SUFFIX = ".h5.xet.pomoho.com";
/** Platform sites and their CDNs are never "public media", even with a media extension. */
const PLATFORM_FAMILIES = [
  "bilibili.com",
  "b23.tv",
  "bilivideo.com",
  "bilivideo.cn",
  "hdslb.com",
  "youtube.com",
  "youtu.be",
  "googlevideo.com",
  "douyin.com",
  "iesdouyin.com",
  "douyinvod.com",
  "pomoho.com",
  "xet.tech",
  "xiaoe-tech.com",
  "xiaoeknow.com",
  "xiaoecloud.com",
  // 学丞: only the plain MP4 addresses of `xuecheng()` are sources; the site, its API and its
  // encrypted HLS stream are not "public media" either.
  "ixuecheng.cn",
];

export type Classified =
  | { kind: "source"; source: RecognizedSource }
  /** A short link that must be followed before it means anything. */
  | { kind: "short"; platform: "bilibili" | "douyin"; url: URL }
  | null;

// Chinese punctuation ends a URL: share text often runs straight on ("…/BV1xx，快来看").
const URL_TOKEN = /(?<![\w@])https?:\/\/[^\s<>"'`，。！？；：、“”‘’（）【】《》「」『』]+/giu;
const TRAILING_PUNCTUATION = ".,!?;:，。！？；：、…)]}>》）】〉」』”’";

/** URL-shaped tokens in pasted share text, with surrounding prose punctuation removed. */
export function extractUrlCandidates(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(URL_TOKEN)) {
    let token = match[0];
    while (token !== "" && TRAILING_PUNCTUATION.includes(token.at(-1) ?? "")) {
      token = token.slice(0, -1);
    }
    if (token !== "") found.push(token);
    if (found.length >= 20) break;
  }
  return found;
}

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

function inFamily(host: string, families: readonly string[]): boolean {
  return families.some((family) => host === family || host.endsWith(`.${family}`));
}

/** Tenant subdomains exactly one label deep under the 小鹅通 H5 host. */
function isXiaoeHost(host: string): boolean {
  if (!host.endsWith(XIAOE_SUFFIX)) return false;
  const tenant = host.slice(0, -XIAOE_SUFFIX.length);
  return tenant !== "" && !tenant.includes(".");
}

/**
 * A bangumi page (anime, documentaries, films, series): one episode (`ep`), or a whole work
 * (`ss`). Whether a work is a single film or many episodes, only fetching can tell.
 */
function bangumi(url: URL): Classified {
  const match = /^\/bangumi\/play\/(ep|ss)([1-9][0-9]{0,14})\/?$/i.exec(url.pathname);
  if (!match?.[1] || !match[2]) return null;
  const id = `${match[1].toLowerCase()}${match[2]}`;
  return {
    kind: "source",
    source: {
      platform: "bilibili",
      canonicalUrl: `https://www.bilibili.com/bangumi/play/${id}`,
      sourceKey: `bilibili:${id}`,
    },
  };
}

function bilibili(url: URL): Classified {
  const match = /\/video\/(BV[0-9A-Za-z]{10}|av[0-9]+)(?:\/|$)/i.exec(url.pathname);
  if (!match?.[1]) return bangumi(url);
  const raw = match[1];
  const id = /^bv/i.test(raw) ? `BV${raw.slice(2)}` : raw.toLowerCase();
  const page = Number.parseInt(url.searchParams.get("p") ?? "1", 10);
  const p = Number.isFinite(page) && page > 1 ? page : 1;
  return {
    kind: "source",
    source: {
      platform: "bilibili",
      canonicalUrl: `https://www.bilibili.com/video/${id}${p > 1 ? `?p=${p}` : ""}`,
      sourceKey: `bilibili:${id.toLowerCase()}:p${p}`,
    },
  };
}

function youtube(url: URL, host: string): Classified {
  let id = "";
  const path = url.pathname.replace(/\/+$/, "");
  if (host === "youtu.be") id = path.split("/").find((part) => part !== "") ?? "";
  else if (path === "/watch") id = url.searchParams.get("v") ?? "";
  else id = /^\/(?:shorts|live|embed)\/([^/]+)$/.exec(path)?.[1] ?? "";
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
  return {
    kind: "source",
    source: {
      platform: "youtube",
      canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
      sourceKey: `youtube:${id}`,
    },
  };
}

/**
 * One Douyin work by its id, however the link named it; a video and an image post look the same
 * here, and fetching says which it is.
 */
function douyin(id: string | undefined): Classified {
  if (!id) return null;
  return {
    kind: "source",
    source: {
      platform: "douyin",
      canonicalUrl: `https://www.douyin.com/video/${id}`,
      sourceKey: `douyin:${id}`,
    },
  };
}

/**
 * On douyin.com: the work's own page (`/video/<id>`, `/note/<id>`), else the one a list page
 * (a profile, the feed, search) shows in its overlay and names in `modal_id`.
 */
function douyinPage(url: URL): Classified {
  const fromPath = /^\/(?:video|note)\/([0-9]{8,32})\/?$/.exec(url.pathname)?.[1];
  const modal = url.searchParams.get("modal_id") ?? "";
  return douyin(fromPath ?? (/^[0-9]{8,32}$/.test(modal) ? modal : undefined));
}

function douyinSharePage(url: URL): Classified {
  return douyin(/^\/share\/(?:video|note|slides)\/([0-9]{8,32})\/?$/.exec(url.pathname)?.[1]);
}

function xiaoe(url: URL, host: string): Classified {
  if (url.protocol !== "https:") return null;
  const id = /^\/p\/course\/video\/(v_[0-9A-Za-z_-]{6,80})\/?$/.exec(url.pathname)?.[1];
  if (id) {
    // The lesson page keeps its query: the player needs it, and it becomes the audio Referer.
    return {
      kind: "source",
      source: { platform: "xiaoe", canonicalUrl: url.toString(), sourceKey: `xiaoe:${host}:${id}` },
    };
  }
  // A live lesson (core's `xiaoeLiveUrl`): identity only. Its replay arrives through the
  // extension and is fetched without a Referer, so the query has no use and is dropped.
  const alive = /^\/p\/course\/alive\/(l_[0-9A-Za-z_-]{6,80})\/?$/.exec(url.pathname)?.[1];
  if (!alive) return null;
  return {
    kind: "source",
    source: {
      platform: "xiaoe",
      canonicalUrl: `https://${host}/p/course/alive/${alive}`,
      sourceKey: `xiaoe:${host}:${alive}`,
    },
  };
}

/**
 * One 学丞 lesson video by the address the course page hands its buyer: stable, unsigned, served
 * to anonymous requests. Query and hash are dropped; the stem is the identity.
 */
export function xuecheng(url: URL, host: string): Classified {
  if (url.protocol !== "https:" || host !== XUECHENG_VIDEO_HOST) return null;
  const match = XUECHENG_VIDEO_PATH.exec(url.pathname);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const stem = match[3].toLowerCase();
  return {
    kind: "source",
    source: {
      platform: "xuecheng",
      canonicalUrl: `https://${XUECHENG_VIDEO_HOST}/upload/videos/${match[1]}/${match[2]}/${stem}.mp4`,
      sourceKey: `xuecheng:${stem}`,
    },
  };
}

async function publicMedia(url: URL): Promise<Classified> {
  const checked = checkPublicUrl(url);
  if (!checked.ok) return null;
  const name = checked.url.pathname.split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  if (dot < 0 || !MEDIA_EXTENSIONS.has(name.slice(dot).toLowerCase())) return null;
  const canonicalUrl = checked.url.toString();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalUrl));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return {
    kind: "source",
    source: { platform: "web", canonicalUrl, sourceKey: `web:${hex.slice(0, 16)}` },
  };
}

/**
 * What one URL means, without any network access. Rejects non-http(s), credentials and
 * non-default ports for every platform.
 */
export async function classifyUrl(raw: string): Promise<Classified> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "" || url.port !== "") return null;
  url.hash = "";
  const host = hostOf(url);
  if (BILIBILI_HOSTS.has(host)) return bilibili(url);
  if (B23_HOSTS.has(host)) return { kind: "short", platform: "bilibili", url };
  if (YOUTUBE_HOSTS.has(host)) return youtube(url, host);
  if (DOUYIN_HOSTS.has(host)) return douyinPage(url);
  if (host === DOUYIN_SHORT_HOST) return { kind: "short", platform: "douyin", url };
  if (IESDOUYIN_HOSTS.has(host)) return douyinSharePage(url);
  if (isXiaoeHost(host)) return xiaoe(url, host);
  if (host === XUECHENG_VIDEO_HOST) return xuecheng(url, host);
  if (inFamily(host, PLATFORM_FAMILIES)) return null;
  return publicMedia(url);
}

type RecognizerContext = { fetch: Fetch; userAgent: string };

/**
 * Follows a short link hop by hop until it names a video. Every hop must pass the public-URL
 * check, and the destination must be the same platform's video page.
 */
async function resolveShortLink(
  ctx: RecognizerContext,
  start: { platform: "bilibili" | "douyin"; url: URL },
  signal: AbortSignal,
): Promise<RecognizedSource | null> {
  const deadline = Date.now() + 15_000;
  let current = start.url;
  try {
    for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
      const exchange = await Exchange.open(
        ctx.fetch,
        current,
        { headers: { "User-Agent": ctx.userAgent } },
        { headersMs: 10_000, idleMs: 10_000, deadline },
        signal,
      );
      let location: string | null;
      try {
        const redirected = exchange.status >= 300 && exchange.status < 400;
        location = redirected ? exchange.header("location") : null;
      } finally {
        exchange.close();
      }
      if (location === null) return null;
      const checked = checkPublicUrl(safeUrl(location, current) ?? "");
      if (!checked.ok) return null;
      const next = await classifyUrl(checked.url.toString());
      if (next?.kind === "source")
        return next.source.platform === start.platform ? next.source : null;
      if (next?.kind !== "short" || next.platform !== start.platform) return null;
      current = next.url;
    }
    return null;
  } catch (error) {
    if (error instanceof JobFailure) throw error;
    if (error instanceof HttpFailure) {
      throw new JobFailure("source_unavailable", "短链接解析失败，请稍后重试或粘贴完整链接");
    }
    throw error;
  }
}

function safeUrl(location: string, base: URL): string | null {
  try {
    return new URL(location, base).toString();
  } catch {
    return null;
  }
}

export function createRecognizer(ctx: RecognizerContext) {
  return async function recognize(
    input: string,
    signal: AbortSignal,
  ): Promise<RecognizedSource | null> {
    for (const candidate of extractUrlCandidates(input)) {
      const classified = await classifyUrl(candidate);
      if (classified?.kind === "source") return classified.source;
      if (classified?.kind === "short") {
        const resolved = await resolveShortLink(ctx, classified, signal);
        if (resolved) return resolved;
      }
    }
    return null;
  };
}
