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

/** How long a jump from the 选集 list to another part waits for that page to load. */
export const JUMP_MS = 30_000;

/**
 * A one-time note, kept per tab, that the next page of this Bilibili video (any part) should open
 * its panel: the person clicked a part in the 选集 list to read it, and the jump reloads the page.
 */
export type JumpMark = { video: string; until: number };

function videoKey(page: Extract<VideoPage, { platform: "bilibili" }>): string {
  return page.bvid !== null ? page.bvid.toLowerCase() : `av${page.aid}`;
}

export function jumpMark(
  page: Extract<VideoPage, { platform: "bilibili" }>,
  now: number,
): JumpMark {
  return { video: videoKey(page), until: now + JUMP_MS };
}

/**
 * Whether a page that just loaded is the one a jump was for: the same video, before the mark ran
 * out. The mark is used up either way by whoever asks.
 */
export function jumpLanded(mark: unknown, page: VideoPage | null, now: number): boolean {
  if (!mark || typeof mark !== "object") return false;
  const { video, until } = mark as Partial<JumpMark>;
  if (typeof video !== "string" || typeof until !== "number" || now > until) return false;
  return page?.platform === "bilibili" && (page.bvid !== null || page.aid !== null)
    ? videoKey(page) === video
    : false;
}
