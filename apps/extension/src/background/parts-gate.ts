import { recognizePage, type VideoPage } from "../capture/pages";

/**
 * Which Bilibili video a content script asking about a video's parts (分 P) speaks for: the one
 * its tab shows. The page it names must be that same video (any of its parts); a bangumi episode,
 * another video or any other page is refused (null), so a page's own script cannot spend the
 * extension's token on videos the person is not looking at. Answers the tab's own page.
 */
export function bilibiliPartsPage(
  tabUrl: string | undefined,
  pageUrl: unknown,
): Extract<VideoPage, { platform: "bilibili" }> | null {
  const tab = recognizePage(tabUrl);
  if (tab?.platform !== "bilibili" || (tab.bvid === null && tab.aid === null)) return null;
  if (typeof pageUrl !== "string" || pageUrl.length > 2_000) return null;
  const asked = recognizePage(pageUrl);
  if (asked?.platform !== "bilibili") return null;
  const same =
    tab.bvid !== null
      ? asked.bvid?.toLowerCase() === tab.bvid.toLowerCase()
      : asked.aid === tab.aid;
  return same ? tab : null;
}
