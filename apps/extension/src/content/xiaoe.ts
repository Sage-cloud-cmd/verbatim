import type { ImportRequest } from "@verbatim/contract";
import { probeXiaoeShop } from "../background/page-scripts";
import { isXiaoeOfficialHost, type VideoPage, type XiaoeShopLookup } from "../capture/pages";
import { createXiaoeSite, lessonMediaFor, type XiaoeSite } from "../capture/xiaoe";
import type { Result } from "../lib/api";
import { realPace, xiaoeTransport } from "./course-sources";

// 小鹅通 in the page: which shop a page on the shop's own domain belongs to, and a lesson page's
// own 「转文字」, read straight from the shop the way its page reads it — no waiting for the
// video to play.

let probed: string | null | undefined;

/**
 * The shop this page belongs to, for a shop on its own domain: read once from the page (the
 * `app_id` its own scripts and styles are loaded with). 小鹅通's own domains name the shop in the
 * address and are not asked here. The content script only runs on such a domain once the person
 * turned it on, so the page is known to be 小鹅通's.
 */
export const pageShop: XiaoeShopLookup = (host) => {
  if (isXiaoeOfficialHost(host) || host !== location.hostname) return null;
  if (probed === undefined) probed = probeXiaoeShop().appId;
  return probed;
};

let site: XiaoeSite | null = null;

/** Added to why a lesson has no audio Verbatim can take: the way round needs no address. */
export const WAY_ROUND = "可以录屏后到网站上传。";

/**
 * The import for the lesson this page plays: its MP3 address, fresh from the shop. The lesson's
 * course (`product_id` in the address) goes along, as the page's own request sends it; without
 * one the lesson stands for itself.
 */
export async function captureXiaoeLesson(
  page: Extract<VideoPage, { platform: "xiaoe" }>,
): Promise<Result<ImportRequest>> {
  const appId = new URL(page.pageUrl).hostname.split(".")[0] ?? "";
  const productId = new URL(location.href).searchParams.get("product_id")?.trim() || page.videoId;
  site ??= createXiaoeSite(xiaoeTransport, realPace);
  const answer = await lessonMediaFor(site, {
    appId,
    videoId: page.videoId,
    productId: /^[0-9A-Za-z_-]{1,80}$/.test(productId) ? productId : page.videoId,
    title: document.title,
  });
  if (!answer.ok) return { ok: false, message: answer.failure.message };
  if (!answer.value.available) {
    return { ok: false, message: `${answer.value.reason}，${WAY_ROUND}` };
  }
  return { ok: true, value: answer.value.request };
}
